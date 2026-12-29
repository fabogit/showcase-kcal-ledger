import { z } from "zod";
import {
  HttpResponseTooLargeError,
  createTimeoutController,
  isErrorWithName,
  parseRetryAfterSeconds,
  readBoundedResponseText,
} from "../../shared/httpClient.ts";
import {
  PublicDatasetAdapterError,
  normalizeUsdaFood,
  type PublicFoodCandidate,
} from "../../shared/publicFoods.ts";
import {
  DEFAULT_PUBLIC_DATASET_TIMEOUT_MS,
  MAX_PUBLIC_DATASET_RESPONSE_BYTES,
  type PublicDatasetAdapter,
  type PublicDatasetSearchContext,
} from "./types.ts";

export const USDA_FDC_SEARCH_ENDPOINT = "https://api.nal.usda.gov/fdc/v1/foods/search";

const UsdaSearchResponseSchema = z.object({
  foods: z.array(z.unknown()).optional(),
});

const OVERSIZED_USDA_MESSAGE = "USDA FoodData Central returned an oversized response.";
const VISIBLE_ASCII_KEY_PATTERN = /^[\x21-\x7E]+$/;

export interface CreateUsdaFdcAdapterOptions {
  readonly apiKey: string;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly fetchImpl?: typeof fetch;
}

/**
 * Worker-side USDA FoodData Central adapter authenticating strictly via the X-Api-Key header
 * (never query string), with hardcoded endpoint, redirect rejection, timeout, and byte cap.
 */
export function createUsdaFdcAdapter(options: CreateUsdaFdcAdapterOptions): PublicDatasetAdapter {
  const apiKey = options.apiKey.trim();
  const timeoutMs = options.timeoutMs ?? DEFAULT_PUBLIC_DATASET_TIMEOUT_MS;
  const maxResponseBytes = options.maxResponseBytes ?? MAX_PUBLIC_DATASET_RESPONSE_BYTES;
  const fetchImpl = options.fetchImpl ?? fetch;

  return {
    id: "usda_fdc",

    async search(
      query: string,
      limit: number,
      context?: PublicDatasetSearchContext,
    ): Promise<PublicFoodCandidate[]> {
      if (!apiKey || !VISIBLE_ASCII_KEY_PATTERN.test(apiKey)) {
        throw new PublicDatasetAdapterError(
          "usda_fdc",
          "provider_not_configured",
          "USDA FoodData Central is not configured on this server.",
        );
      }

      const { signal, isTimedOut, cleanup } = createTimeoutController(
        timeoutMs,
        context?.signal,
        "USDA FoodData Central request timed out.",
      );

      try {
        const response = await fetchImpl(USDA_FDC_SEARCH_ENDPOINT, {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "X-Api-Key": apiKey,
          },
          body: JSON.stringify({
            query: query.trim(),
            pageSize: limit,
            dataType: ["Foundation", "SR Legacy", "Branded"],
          }),
          redirect: "error",
          signal,
        });

        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          if (response.status === 429) {
            throw new PublicDatasetAdapterError(
              "usda_fdc",
              "rate_limited",
              "USDA FoodData Central rate limit reached. Try again shortly.",
              parseRetryAfterSeconds(response.headers.get("Retry-After")),
              429,
            );
          }
          if (response.status >= 500) {
            throw new PublicDatasetAdapterError(
              "usda_fdc",
              "upstream_unavailable",
              "USDA FoodData Central is temporarily unavailable.",
              undefined,
              response.status,
            );
          }
          throw new PublicDatasetAdapterError(
            "usda_fdc",
            "upstream_unavailable",
            "USDA FoodData Central rejected the request.",
            undefined,
            response.status,
          );
        }

        let rawText: string;
        try {
          rawText = await readBoundedResponseText(
            response,
            maxResponseBytes,
            OVERSIZED_USDA_MESSAGE,
          );
        } catch (error) {
          if (error instanceof HttpResponseTooLargeError) {
            throw new PublicDatasetAdapterError(
              "usda_fdc",
              "invalid_output",
              OVERSIZED_USDA_MESSAGE,
            );
          }
          throw error;
        }

        let decoded: unknown;
        try {
          decoded = JSON.parse(rawText);
        } catch {
          throw new PublicDatasetAdapterError(
            "usda_fdc",
            "invalid_output",
            "USDA FoodData Central returned invalid JSON.",
          );
        }

        const parsed = UsdaSearchResponseSchema.safeParse(decoded);
        if (!parsed.success) {
          throw new PublicDatasetAdapterError(
            "usda_fdc",
            "invalid_output",
            "USDA FoodData Central returned an unexpected response.",
          );
        }

        const results: PublicFoodCandidate[] = [];
        for (const food of parsed.data.foods ?? []) {
          const normalized = normalizeUsdaFood(food);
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
            "usda_fdc",
            "timeout",
            "USDA FoodData Central timed out. Try again shortly.",
          );
        }
        if (isErrorWithName(error, "AbortError")) {
          throw error;
        }
        throw new PublicDatasetAdapterError(
          "usda_fdc",
          "upstream_unavailable",
          "Unable to reach USDA FoodData Central.",
        );
      } finally {
        cleanup();
      }
    },
  };
}
