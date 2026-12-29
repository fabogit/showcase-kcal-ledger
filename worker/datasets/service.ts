import {
  PUBLIC_DATASET_MERGED_LIMIT_MAX,
  PublicDatasetAdapterError,
  getPublicDatasetProviderLabel,
  type PublicDatasetProviderFilter,
  type PublicDatasetProviderId,
  type PublicDatasetSearchResponse,
  type PublicDatasetWarning,
  type PublicFoodCandidate,
} from "../../shared/publicFoods.ts";
import type { PublicDatasetAdapter } from "./types.ts";

export interface ExecutePublicDatasetSearchOptions {
  readonly query: string;
  readonly limit: number;
  readonly providerFilter: PublicDatasetProviderFilter;
  readonly adapters: readonly PublicDatasetAdapter[];
  readonly signal?: AbortSignal;
}

function selectPrimaryFailure(
  errors: readonly [PublicDatasetAdapterError, ...PublicDatasetAdapterError[]],
): PublicDatasetAdapterError {
  const priority: Readonly<Record<PublicDatasetAdapterError["code"], number>> = {
    timeout: 0,
    rate_limited: 1,
    invalid_output: 2,
    upstream_unavailable: 3,
    provider_not_configured: 4,
  };
  let best: PublicDatasetAdapterError = errors[0];
  for (let i = 1; i < errors.length; i += 1) {
    const candidate = errors[i];
    if (candidate && priority[candidate.code] < priority[best.code]) {
      best = candidate;
    }
  }
  return best;
}

/**
 * Runs enabled public nutrition dataset adapters concurrently, deduplicates normalized results,
 * surfaces partial failures as warnings, and throws only when every queried adapter fails.
 * Never logs raw query text, API keys, or upstream payloads.
 */
export async function executePublicDatasetSearch(
  options: ExecutePublicDatasetSearchOptions,
): Promise<PublicDatasetSearchResponse> {
  const { query, limit, providerFilter, adapters, signal } = options;

  const selectedAdapters =
    providerFilter === "all"
      ? [...adapters]
      : adapters.filter((adapter) => adapter.id === providerFilter);

  if (selectedAdapters.length === 0) {
    if (providerFilter === "usda_fdc") {
      throw new PublicDatasetAdapterError(
        "usda_fdc",
        "provider_not_configured",
        "USDA FoodData Central is not configured on this server.",
      );
    }
    throw new PublicDatasetAdapterError(
      providerFilter === "open_food_facts" ? "open_food_facts" : "open_food_facts",
      "provider_not_configured",
      "No public nutrition dataset provider is configured on this server.",
    );
  }

  const startedAt = Date.now();
  const settled = await Promise.allSettled(
    selectedAdapters.map((adapter) =>
      adapter.search(query, limit, signal ? { signal } : undefined),
    ),
  );

  if (signal?.aborted) {
    throw signal.reason !== undefined ? signal.reason : new Error("Public dataset search aborted.");
  }

  const sourcesQueried: PublicDatasetProviderId[] = selectedAdapters.map((adapter) => adapter.id);
  const warnings: PublicDatasetWarning[] = [];
  const failures: PublicDatasetAdapterError[] = [];
  const seenKeys = new Set<string>();
  const items: PublicFoodCandidate[] = [];
  let succeededCount = 0;

  const adapterErrorForIndex = (
    adapter: PublicDatasetAdapter,
    outcome: PromiseSettledResult<PublicFoodCandidate[]>,
  ) => {
    if (outcome.status === "fulfilled") {
      return null;
    }
    const reason: unknown = outcome.reason;
    return reason instanceof PublicDatasetAdapterError
      ? reason
      : new PublicDatasetAdapterError(
          adapter.id,
          "upstream_unavailable",
          `Unable to reach ${getPublicDatasetProviderLabel(adapter.id)}.`,
        );
  };

  for (let i = 0; i < settled.length; i += 1) {
    const adapter = selectedAdapters[i];
    const outcome = settled[i];
    if (!adapter || !outcome) {
      continue;
    }

    if (outcome.status === "fulfilled") {
      succeededCount += 1;
      for (const candidate of outcome.value) {
        const dedupeKey = `${candidate.provider}:${candidate.externalId}`;
        if (seenKeys.has(dedupeKey)) {
          continue;
        }
        seenKeys.add(dedupeKey);
        items.push(candidate);
        if (items.length >= PUBLIC_DATASET_MERGED_LIMIT_MAX) {
          break;
        }
      }
      continue;
    }

    const adapterError = adapterErrorForIndex(adapter, outcome);
    if (!adapterError) {
      continue;
    }

    failures.push(adapterError);
    if (adapterError.code !== "provider_not_configured") {
      const warning: PublicDatasetWarning = {
        provider: adapterError.provider,
        code: adapterError.code,
        message: adapterError.message,
        ...(adapterError.retryAfterSeconds !== undefined
          ? { retryAfterSeconds: adapterError.retryAfterSeconds }
          : {}),
      };
      warnings.push(warning);
    }
  }

  if (succeededCount > 0 && warnings.length > 0) {
    console.warn(
      JSON.stringify({
        event: "public_food_search_partial_warning",
        sourcesQueried,
        resultCount: items.length,
        warningCount: warnings.length,
        latencyMs: Date.now() - startedAt,
      }),
    );
  }

  const firstFailure = failures[0];
  if (succeededCount === 0 && firstFailure) {
    throw selectPrimaryFailure([firstFailure, ...failures.slice(1)]);
  }

  return {
    query,
    items,
    sourcesQueried,
    warnings,
  };
}
