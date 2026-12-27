import { describe, expect, it, vi } from "vite-plus/test";
import {
  ESTIMATION_MAX_CANDIDATES,
  EstimationProviderError,
  type EstimationProvider,
  type EstimationRequest,
  type SavedFoodCandidate,
} from "./estimation.ts";
import {
  HYBRID_PROVIDER_ID,
  HybridEstimationProvider,
  MANUAL_PROVIDER_ID,
  ManualFallbackProvider,
  SAVED_FOODS_LOCAL_PROVIDER_ID,
  SavedFoodScaleOverflowError,
  mapEstimationErrorStatus,
} from "./estimationProviders.ts";

function makeCandidate(index: number, overrides?: Partial<SavedFoodCandidate>): SavedFoodCandidate {
  return {
    id: `sf-${index}`,
    name: `Food ${index}`,
    normalizedName: `food ${index}`,
    referenceAmount: 100,
    referenceUnit: "g",
    defaultServingAmount: null,
    defaultServingLabel: null,
    kcal: 150,
    proteinG: 10,
    carbsG: 20,
    fatG: 3,
    ...overrides,
  };
}

describe("shared/estimationProviders", () => {
  it("ManualFallbackProvider returns fallbackSuggested=true with zero items", async () => {
    const manual = new ManualFallbackProvider();
    expect(manual.id).toBe(MANUAL_PROVIDER_ID);

    const response = await manual.estimate({
      text: "  grilled cheese  ",
      mode: "manual",
      savedFoods: [makeCandidate(1)],
      defaultMealSlot: "lunch",
    });

    expect(response).toEqual({
      items: [],
      waterMl: 0,
      providerId: MANUAL_PROVIDER_ID,
      inferredMealSlot: "lunch",
      rawInput: "grilled cheese",
      fallbackSuggested: true,
    });
  });

  it("HybridEstimationProvider enforces manual, exact hit, overflow, 30-candidate cap, and ai_only zero-shot", async () => {
    const manual = new ManualFallbackProvider();
    const fallbackEstimate = vi.fn<EstimationProvider["estimate"]>(
      async (req: EstimationRequest) => ({
        items: [],
        waterMl: 0,
        providerId: "fake_ai",
        inferredMealSlot: null,
        rawInput: req.text.trim(),
        fallbackSuggested: false,
      }),
    );
    const fallback: EstimationProvider = {
      id: "fake_ai",
      estimate: fallbackEstimate,
    };

    const manyFoods = Array.from({ length: 35 }, (_, idx) => makeCandidate(idx + 1));
    const oats = makeCandidate(99, {
      id: "sf-oats",
      name: "Rolled Oats",
      normalizedName: "rolled oats",
      kcal: 389,
      proteinG: 16.9,
      carbsG: 66.3,
      fatG: 6.9,
    });
    const hybrid = new HybridEstimationProvider({
      manualProvider: manual,
      fallbackProvider: fallback,
      lookupExactSavedFood: async (normalizedName) =>
        normalizedName === "rolled oats" ? oats : null,
    });

    expect(hybrid.id).toBe(HYBRID_PROVIDER_ID);

    // manual mode bypasses fallback
    const manualResult = await hybrid.estimate({
      text: "Rolled Oats",
      mode: "manual",
      savedFoods: [oats],
    });
    expect(manualResult.providerId).toBe(MANUAL_PROVIDER_ID);
    expect(manualResult.fallbackSuggested).toBe(true);
    expect(fallbackEstimate).not.toHaveBeenCalled();

    // exact hit in hybrid returns saved_foods_local without calling fallback
    const hitResult = await hybrid.estimate({
      text: "200g rolled oats",
      mode: "hybrid",
      savedFoods: [],
    });
    expect(hitResult.providerId).toBe(SAVED_FOODS_LOCAL_PROVIDER_ID);
    expect(hitResult.items).toHaveLength(1);
    expect(hitResult.items[0]?.kcal).toBe(778);
    expect(fallbackEstimate).not.toHaveBeenCalled();

    // overflow throws SavedFoodScaleOverflowError without calling fallback
    await expect(
      hybrid.estimate({
        text: "50000g rolled oats",
        mode: "hybrid",
        savedFoods: [],
      }),
    ).rejects.toBeInstanceOf(SavedFoodScaleOverflowError);
    expect(fallbackEstimate).not.toHaveBeenCalled();

    // miss in hybrid caps savedFoods forwarded to fallback at ESTIMATION_MAX_CANDIDATES (30)
    await hybrid.estimate({
      text: "chicken soup and bread",
      mode: "hybrid",
      savedFoods: manyFoods,
    });
    expect(fallbackEstimate).toHaveBeenCalledTimes(1);
    expect(fallbackEstimate.mock.calls[0]?.[0].savedFoods).toHaveLength(ESTIMATION_MAX_CANDIDATES);

    // ai_only skips local match and passes savedFoods: []
    await hybrid.estimate({
      text: "Rolled Oats",
      mode: "ai_only",
      savedFoods: [oats, ...manyFoods],
    });
    expect(fallbackEstimate).toHaveBeenCalledTimes(2);
    expect(fallbackEstimate.mock.calls[1]?.[0].savedFoods).toEqual([]);
  });

  it("mapEstimationErrorStatus maps every EstimationProviderError code to the Worker HTTP status", () => {
    expect(
      mapEstimationErrorStatus(new EstimationProviderError("missing_api_key", "missing")),
    ).toBe(503);
    expect(
      mapEstimationErrorStatus(new EstimationProviderError("invalid_api_key", "invalid")),
    ).toBe(502);
    expect(mapEstimationErrorStatus(new EstimationProviderError("rate_limited", "limit"))).toBe(
      429,
    );
    expect(mapEstimationErrorStatus(new EstimationProviderError("timeout", "slow"))).toBe(504);
    expect(mapEstimationErrorStatus(new EstimationProviderError("invalid_output", "bad"))).toBe(
      502,
    );
    expect(
      mapEstimationErrorStatus(
        new EstimationProviderError("upstream_unavailable", "client err", undefined, 400),
      ),
    ).toBe(502);
    expect(
      mapEstimationErrorStatus(
        new EstimationProviderError("upstream_unavailable", "forbidden", undefined, 403),
      ),
    ).toBe(502);
    expect(
      mapEstimationErrorStatus(
        new EstimationProviderError("upstream_unavailable", "teapot", undefined, 499),
      ),
    ).toBe(502);
    expect(
      mapEstimationErrorStatus(
        new EstimationProviderError("upstream_unavailable", "server err", undefined, 500),
      ),
    ).toBe(503);
    expect(
      mapEstimationErrorStatus(new EstimationProviderError("upstream_unavailable", "no status")),
    ).toBe(503);
  });
});
