import { z } from "zod";
import {
  HttpResponseTooLargeError,
  createTimeoutController,
  isErrorWithName,
  parseRetryAfterSeconds,
  readBoundedResponseText,
} from "../../shared/httpClient.ts";
import {
  PUBLIC_DATASET_DEFAULT_USER_AGENT,
  PublicDatasetAdapterError,
  isBarcodeQuery,
  normalizeOpenFoodFactsProduct,
  sanitizeOpenFoodFactsUserAgent,
  type PublicFoodCandidate,
} from "../../shared/publicFoods.ts";
import {
  DEFAULT_PUBLIC_DATASET_TIMEOUT_MS,
  MAX_PUBLIC_DATASET_RESPONSE_BYTES,
  type PublicDatasetAdapter,
  type PublicDatasetSearchContext,
} from "./types.ts";

export const OPEN_FOOD_FACTS_ORIGIN = "https://world.openfoodfacts.org";
export const OPEN_FOOD_FACTS_FIELDS =
  "code,product_name,brands,quantity,product_quantity_unit,nutrition_data_per,serving_size,serving_quantity,nutriments";

const OffSearchResponseSchema = z.object({
  products: z.array(z.unknown()).optional(),
});

const OffBarcodeResponseSchema = z.object({
  status: z.number().optional(),
  product: z.unknown().optional(),
});

const OVERSIZED_OFF_MESSAGE = "Open Food Facts returned an oversized response.";

export interface CreateOpenFoodFactsAdapterOptions {
  readonly userAgent?: string;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly fetchImpl?: typeof fetch;
}

function buildOpenFoodFactsUrl(query: string, limit: number): { url: string; isBarcode: boolean } {
  const trimmed = query.trim();
  if (isBarcodeQuery(trimmed)) {
    const barcodeUrl = new URL(
      `/api/v2/product/${encodeURIComponent(trimmed)}.json`,
      OPEN_FOOD_FACTS_ORIGIN,
    );
    barcodeUrl.searchParams.set("fields", OPEN_FOOD_FACTS_FIELDS);
    return { url: barcodeUrl.toString(), isBarcode: true };
  }

  const searchUrl = new URL("/cgi/search.pl", OPEN_FOOD_FACTS_ORIGIN);
  searchUrl.searchParams.set("search_terms", trimmed);
  searchUrl.searchParams.set("search_simple", "1");
  searchUrl.searchParams.set("action", "process");
  searchUrl.searchParams.set("json", "1");
  searchUrl.searchParams.set("page_size", String(limit));
  searchUrl.searchParams.set("fields", OPEN_FOOD_FACTS_FIELDS);
  return { url: searchUrl.toString(), isBarcode: false };
}

/**
 * Worker-side Open Food Facts adapter using hardcoded origin, strict fields projection,
 * sanitized User-Agent, redirect rejection, AbortController timeout, and streaming byte cap.
 */
export function createOpenFoodFactsAdapter(
  options: CreateOpenFoodFactsAdapterOptions = {},
): PublicDatasetAdapter {
  const userAgent = sanitizeOpenFoodFactsUserAgent(
    options.userAgent ?? PUBLIC_DATASET_DEFAULT_USER_AGENT,
  );
  const timeoutMs = options.timeoutMs ?? DEFAULT_PUBLIC_DATASET_TIMEOUT_MS;
  const maxResponseBytes = options.maxResponseBytes ?? MAX_PUBLIC_DATASET_RESPONSE_BYTES;
  const fetchImpl = options.fetchImpl ?? fetch;

  return {
    id: "open_food_facts",

    async search(
      query: string,
      limit: number,
      context?: PublicDatasetSearchContext,
    ): Promise<PublicFoodCandidate[]> {
      const { url, isBarcode } = buildOpenFoodFactsUrl(query, limit);
      const { signal, isTimedOut, cleanup } = createTimeoutController(
        timeoutMs,
        context?.signal,
        "Open Food Facts request timed out.",
      );

      try {
        const response = await fetchImpl(url, {
          method: "GET",
          headers: {
            Accept: "application/json",
            "User-Agent": userAgent,
          },
          redirect: "error",
          signal,
        });

        if (isBarcode && response.status === 404) {
          await response.body?.cancel().catch(() => undefined);
          return [];
        }

        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          if (response.status === 429) {
            throw new PublicDatasetAdapterError(
              "open_food_facts",
              "rate_limited",
              "Open Food Facts rate limit reached. Try again shortly.",
              parseRetryAfterSeconds(response.headers.get("Retry-After")),
              429,
            );
          }
          if (response.status >= 500) {
            throw new PublicDatasetAdapterError(
              "open_food_facts",
              "upstream_unavailable",
              "Open Food Facts is temporarily unavailable.",
              undefined,
              response.status,
            );
          }
          throw new PublicDatasetAdapterError(
            "open_food_facts",
            "upstream_unavailable",
            "Open Food Facts rejected the request.",
            undefined,
            response.status,
          );
        }

        let rawText: string;
        try {
          rawText = await readBoundedResponseText(
            response,
            maxResponseBytes,
            OVERSIZED_OFF_MESSAGE,
          );
        } catch (error) {
          if (error instanceof HttpResponseTooLargeError) {
            throw new PublicDatasetAdapterError(
              "open_food_facts",
              "invalid_output",
              OVERSIZED_OFF_MESSAGE,
            );
          }
          throw error;
        }

        let decoded: unknown;
        try {
          decoded = JSON.parse(rawText);
        } catch {
          throw new PublicDatasetAdapterError(
            "open_food_facts",
            "invalid_output",
            "Open Food Facts returned invalid JSON.",
          );
        }

        if (isBarcode) {
          const parsed = OffBarcodeResponseSchema.safeParse(decoded);
          if (!parsed.success) {
            throw new PublicDatasetAdapterError(
              "open_food_facts",
              "invalid_output",
              "Open Food Facts returned an unexpected response.",
            );
          }
          if (parsed.data.status === 0 || !parsed.data.product) {
            return [];
          }
          const normalized = normalizeOpenFoodFactsProduct(parsed.data.product);
          return normalized ? [normalized] : [];
        }

        const parsed = OffSearchResponseSchema.safeParse(decoded);
        if (!parsed.success) {
          throw new PublicDatasetAdapterError(
            "open_food_facts",
            "invalid_output",
            "Open Food Facts returned an unexpected response.",
          );
        }

        const results: PublicFoodCandidate[] = [];
        for (const product of parsed.data.products ?? []) {
          const normalized = normalizeOpenFoodFactsProduct(product);
          if (normalized) {
            results.push(normalized);
          }
          if (results.length >= limit) {
            break;
          }
        }
        return results;
      } catch (error) {
        if (error instanceof PublicDatasetAdapterError) {
          throw error;
        }
        if (context?.signal?.aborted && !isTimedOut()) {
          throw context.signal.reason !== undefined ? context.signal.reason : error;
        }
        if (isTimedOut() || isErrorWithName(error, "TimeoutError")) {
          throw new PublicDatasetAdapterError(
            "open_food_facts",
            "timeout",
            "Open Food Facts timed out. Try again shortly.",
          );
        }
        if (isErrorWithName(error, "AbortError")) {
          throw error;
        }
        throw new PublicDatasetAdapterError(
          "open_food_facts",
          "upstream_unavailable",
          "Unable to reach Open Food Facts.",
        );
      } finally {
        cleanup();
      }
    },
  };
}
