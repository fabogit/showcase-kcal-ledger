import {
  ESTIMATION_MAX_CANDIDATES,
  EstimationProviderError,
  type EstimationContext,
  type EstimationProvider,
  type EstimationRequest,
  type EstimationResponse,
  type SavedFoodCandidate,
} from "./estimation.ts";
import {
  matchSavedFoodCandidate,
  parseSavedFoodQuery,
  type ParsedSavedFoodQuery,
} from "./savedFoodMatcher.ts";

export const MANUAL_PROVIDER_ID = "manual";
export const SAVED_FOODS_LOCAL_PROVIDER_ID = "saved_foods_local";
export const HYBRID_PROVIDER_ID = "hybrid";

/**
 * Maps an EstimationProviderError code (and upstream HTTP status) to the canonical API HTTP status.
 * Preserves exact Worker behavior: upstream 4xx -> 502, upstream 5xx/unknown -> 503.
 */
export function mapEstimationErrorStatus(error: EstimationProviderError): 429 | 502 | 503 | 504 {
  switch (error.code) {
    case "missing_api_key":
      return 503;
    case "invalid_api_key":
      return 502;
    case "upstream_unavailable":
      if (
        error.upstreamStatus !== undefined &&
        error.upstreamStatus >= 400 &&
        error.upstreamStatus < 500
      ) {
        return 502;
      }
      return 503;
    case "rate_limited":
      return 429;
    case "timeout":
      return 504;
    case "invalid_output":
      return 502;
  }
}

/**
 * Zero-network fallback provider signaling direct manual entry in Preview/Diary.
 */
export class ManualFallbackProvider implements EstimationProvider {
  readonly id = MANUAL_PROVIDER_ID;

  async estimate(request: EstimationRequest): Promise<EstimationResponse> {
    return {
      items: [],
      waterMl: 0,
      providerId: MANUAL_PROVIDER_ID,
      inferredMealSlot: request.defaultMealSlot ?? null,
      rawInput: request.text.trim(),
      fallbackSuggested: true,
    };
  }
}

export class SavedFoodScaleOverflowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SavedFoodScaleOverflowError";
  }
}

export interface HybridEstimationProviderOptions {
  readonly manualProvider: EstimationProvider;
  readonly fallbackProvider: EstimationProvider;
  readonly lookupExactSavedFood?: (normalizedName: string) => Promise<SavedFoodCandidate | null>;
}

/**
 * Default strategy provider honoring all 3 Estimation Modes:
 * - manual: delegates immediately to ManualFallbackProvider (zero DB/AI calls).
 * - hybrid: checks exact normalized Saved Food match first (zero AI calls on hit;
 *           throws SavedFoodScaleOverflowError on overflow per Amendment #2), else delegates
 *           to fallbackProvider with at most ESTIMATION_MAX_CANDIDATES candidate Saved Foods.
 * - ai_only: skips local pre-matching AND passes savedFoods: [] (pure zero-shot per D3-b).
 */
export class HybridEstimationProvider implements EstimationProvider {
  readonly id = HYBRID_PROVIDER_ID;
  private readonly manualProvider: EstimationProvider;
  private readonly fallbackProvider: EstimationProvider;
  private readonly lookupExactSavedFood?: (
    normalizedName: string,
  ) => Promise<SavedFoodCandidate | null>;

  constructor(options: HybridEstimationProviderOptions) {
    this.manualProvider = options.manualProvider;
    this.fallbackProvider = options.fallbackProvider;
    this.lookupExactSavedFood = options.lookupExactSavedFood;
  }

  async estimate(
    request: EstimationRequest,
    context?: EstimationContext,
  ): Promise<EstimationResponse> {
    if (request.mode === "manual") {
      return this.manualProvider.estimate(request, context);
    }

    if (request.mode === "ai_only") {
      return this.fallbackProvider.estimate({ ...request, savedFoods: [] }, context);
    }

    const parsedQuery: ParsedSavedFoodQuery | null = parseSavedFoodQuery(request.text);
    if (parsedQuery) {
      const candidate = this.lookupExactSavedFood
        ? await this.lookupExactSavedFood(parsedQuery.normalizedName)
        : (request.savedFoods.find((food) => food.normalizedName === parsedQuery.normalizedName) ??
          null);

      if (candidate) {
        const matchResult = matchSavedFoodCandidate(
          candidate,
          parsedQuery,
          request.defaultMealSlot ?? null,
        );
        if (matchResult.kind === "overflow") {
          throw new SavedFoodScaleOverflowError(matchResult.message);
        }
        if (matchResult.kind === "match") {
          return {
            items: [matchResult.item],
            waterMl: 0,
            providerId: SAVED_FOODS_LOCAL_PROVIDER_ID,
            inferredMealSlot: request.defaultMealSlot ?? null,
            rawInput: request.text.trim(),
            fallbackSuggested: false,
          };
        }
      }
    }

    const boundedCandidates =
      request.savedFoods.length > ESTIMATION_MAX_CANDIDATES
        ? request.savedFoods.slice(0, ESTIMATION_MAX_CANDIDATES)
        : request.savedFoods;
    return this.fallbackProvider.estimate({ ...request, savedFoods: boundedCandidates }, context);
  }
}
