import type { PublicDatasetProviderId, PublicFoodCandidate } from "../../shared/publicFoods.ts";

export const DEFAULT_PUBLIC_DATASET_TIMEOUT_MS = 7_000;
export const MAX_PUBLIC_DATASET_RESPONSE_BYTES = 512 * 1024;

export interface PublicDatasetSearchContext {
  readonly signal?: AbortSignal;
}

export interface PublicDatasetAdapter {
  readonly id: PublicDatasetProviderId;
  search(
    query: string,
    limit: number,
    context?: PublicDatasetSearchContext,
  ): Promise<PublicFoodCandidate[]>;
}
