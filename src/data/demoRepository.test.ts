import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { MealEntrySchema } from "../../shared/diary.ts";
import {
  ESTIMATION_MAX_CANDIDATES,
  EstimationProviderError,
  type EstimationProvider,
} from "../../shared/estimation.ts";
import {
  MANUAL_PROVIDER_ID,
  SAVED_FOODS_LOCAL_PROVIDER_ID,
} from "../../shared/estimationProviders.ts";
import { HydrationEntrySchema } from "../../shared/hydration.ts";
import { checkMacroCalorieConsistency } from "../../shared/nutrition.ts";
import { SAVED_FOOD_SEARCH_MAX, SavedFoodListItemSchema } from "../../shared/savedFoods.ts";
import { UserSettingsSchema } from "../../shared/settings.ts";
import { ApiError } from "./apiError.ts";
import { DemoRepository } from "./demoRepository.ts";

const FIXED_NOW = new Date("2026-12-27T12:00:00.000Z");

function makeRepo(options?: ConstructorParameters<typeof DemoRepository>[0]): DemoRepository {
  let seq = 0;
  return new DemoRepository({
    now: () => FIXED_NOW,
    idGenerator: () => `demo-gen-${++seq}`,
    ...options,
  });
}

describe("DemoRepository seam", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("seeds valid English fixtures anchored to deterministic options.now() with all reference units and a macro warning example", async () => {
    const repo = makeRepo();
    expect(repo.mode).toBe("demo");

    const settings = await repo.getSettings();
    expect(UserSettingsSchema.safeParse(settings).success).toBe(true);

    const foods = await repo.getSavedFoods();
    expect(foods.length).toBeGreaterThanOrEqual(5);
    const units = new Set(foods.map((food) => food.referenceUnit));
    expect(units).toEqual(new Set(["g", "ml", "serving"]));
    for (const food of foods) {
      expect(SavedFoodListItemSchema.safeParse(food).success).toBe(true);
    }
    expect(foods.some((food) => food.name === "Açaí Berry Bowl")).toBe(true);

    const today = await repo.getDailySnapshot();
    const yesterday = await repo.getDailySnapshot("2026-12-26");
    const twoDaysAgo = await repo.getDailySnapshot("2026-12-25");

    expect(today.date).toBe("2026-12-27");
    expect(today.meals.length).toBeGreaterThan(0);
    expect(today.hydration.length).toBeGreaterThan(0);
    expect(yesterday.meals.length).toBeGreaterThan(0);
    expect(yesterday.hydration.length).toBeGreaterThan(0);
    expect(twoDaysAgo.meals.length).toBeGreaterThan(0);
    expect(twoDaysAgo.hydration.length).toBeGreaterThan(0);

    const allMeals = [...today.meals, ...yesterday.meals, ...twoDaysAgo.meals];
    for (const meal of allMeals) {
      expect(MealEntrySchema.safeParse(meal).success).toBe(true);
    }
    const allHydration = [...today.hydration, ...yesterday.hydration, ...twoDaysAgo.hydration];
    for (const entry of allHydration) {
      expect(HydrationEntrySchema.safeParse(entry).success).toBe(true);
    }

    const slots = new Set(allMeals.map((meal) => meal.mealSlot));
    expect(slots).toEqual(new Set(["breakfast", "lunch", "dinner", "snack"]));

    expect(
      today.meals.some(
        (meal) =>
          checkMacroCalorieConsistency(meal.kcal, meal.proteinG, meal.carbsG, meal.fatG).hasWarning,
      ),
    ).toBe(true);
  });

  it("emits zero fetch calls and zero localStorage/sessionStorage writes across all 14 methods", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("fetch forbidden"));
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    const removeItemSpy = vi.spyOn(Storage.prototype, "removeItem");
    const clearSpy = vi.spyOn(Storage.prototype, "clear");

    const repo = makeRepo();

    await repo.getSettings();
    await repo.updateSettings({
      dailyKcalTarget: 2100,
      dailyProteinTargetG: 155,
      dailyCarbsTargetG: 215,
      dailyFatTargetG: 68,
      dailyWaterTargetMl: 2400,
      timezone: "UTC",
      defaultEstimationMode: "hybrid",
      enablePublicDatasets: false,
    });
    await repo.getDailySnapshot();
    const meal = await repo.createMeal({
      clientRequestId: "iso-meal-1",
      entryDate: "2026-12-27",
      name: "Toast",
      kcal: 150,
      proteinG: 5,
      carbsG: 26,
      fatG: 2.5,
      mealSlot: "breakfast",
      source: "user",
    });
    await repo.updateMeal(meal.id, { kcal: 160 });
    await repo.deleteMeal(meal.id);

    const hyd = await repo.createHydration({
      clientRequestId: "iso-hyd-1",
      entryDate: "2026-12-27",
      amountMl: 300,
      source: "quick_add",
    });
    await repo.updateHydration(hyd.id, { amountMl: 350 });
    await repo.deleteHydration(hyd.id);

    await repo.getSavedFoods("oats");
    const food = await repo.createSavedFood({
      name: "Cottage Cheese",
      referenceAmount: 100,
      referenceUnit: "g",
      kcal: 98,
      proteinG: 11,
      carbsG: 3.4,
      fatG: 4.3,
    });
    await repo.updateSavedFood(food.id, { kcal: 102 });
    await repo.deleteSavedFood(food.id);

    await repo.estimateMeal({ text: "50g rolled oats", mode: "hybrid" });
    await expect(repo.searchPublicFoods({ q: "oats" })).rejects.toMatchObject({
      status: 403,
      code: "public_datasets_disabled",
    });

    await repo.updateSettings({
      dailyKcalTarget: 2100,
      dailyProteinTargetG: 155,
      dailyCarbsTargetG: 215,
      dailyFatTargetG: 68,
      dailyWaterTargetMl: 2400,
      timezone: "UTC",
      defaultEstimationMode: "hybrid",
      enablePublicDatasets: true,
    });
    const publicResults = await repo.searchPublicFoods({ q: "oats" });
    expect(publicResults.items.length).toBeGreaterThan(0);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(setItemSpy).not.toHaveBeenCalled();
    expect(removeItemSpy).not.toHaveBeenCalled();
    expect(clearSpy).not.toHaveBeenCalled();
  });

  it("validates settings, strips -0, and resolves getDailySnapshot(undefined) in the updated time zone", async () => {
    // 2026-12-27T23:30:00Z is 2026-12-28 in Pacific/Auckland (UTC+13)
    const repo = makeRepo({
      now: () => new Date("2026-12-27T23:30:00.000Z"),
    });

    await expect(
      repo.updateSettings({
        dailyKcalTarget: 0,
        dailyProteinTargetG: 100,
        dailyCarbsTargetG: 100,
        dailyFatTargetG: 50,
        dailyWaterTargetMl: 2000,
        timezone: "UTC",
        defaultEstimationMode: "hybrid",
        enablePublicDatasets: false,
      }),
    ).rejects.toMatchObject({
      status: 400,
      fieldErrors: { dailyKcalTarget: expect.any(String) },
    });

    const updated = await repo.updateSettings({
      dailyKcalTarget: 2400,
      dailyProteinTargetG: -0,
      dailyCarbsTargetG: 250,
      dailyFatTargetG: 75,
      dailyWaterTargetMl: 3000,
      timezone: "Pacific/Auckland",
      defaultEstimationMode: "manual",
      enablePublicDatasets: false,
    });

    expect(Object.is(updated.dailyProteinTargetG, 0)).toBe(true);
    expect(updated.timezone).toBe("Pacific/Auckland");

    const snapshot = await repo.getDailySnapshot();
    expect(snapshot.date).toBe("2026-12-28");
    expect(snapshot.summary.kcalTarget).toBe(2400);

    await expect(repo.getDailySnapshot("2026-02-31")).rejects.toMatchObject({ status: 400 });
  });

  it("enforces idempotency, replay-before-FK, delete-then-recreate parity (4A-b), canonical loggedAt, and defensive cloning", async () => {
    const repo = makeRepo();

    // Non-UTC offsets are rejected by shared z.iso.datetime() matching Worker 400 parity.
    await expect(
      repo.createMeal({
        clientRequestId: "req-offset-reject",
        entryDate: "2026-12-27",
        loggedAt: "2026-12-27T10:30:00+02:00",
        mealSlot: "breakfast",
        name: "Rolled Oats",
        kcal: 195,
        proteinG: 8.5,
        carbsG: 33.2,
        fatG: 3.5,
        source: "user",
      }),
    ).rejects.toMatchObject({ status: 400 });

    // Create linked meal with UTC Z timestamp lacking ms -> canonicalized to .sssZ
    const linked = await repo.createMeal({
      clientRequestId: "req-linked-1",
      entryDate: "2026-12-27",
      loggedAt: "2026-12-27T08:30:00Z",
      mealSlot: "breakfast",
      name: "Rolled Oats",
      kcal: 195,
      proteinG: 8.5,
      carbsG: 33.2,
      fatG: 3.5,
      source: "saved_food",
      savedFoodId: "demo-food-oats",
      loggedAmount: 50,
      loggedUnit: "g",
    });

    expect(linked.loggedAt).toBe("2026-12-27T08:30:00.000Z");

    // Mutate returned object to verify defensive cloning
    linked.name = "MUTATED";
    const snapshotAfterCreate = await repo.getDailySnapshot("2026-12-27");
    const persisted = snapshotAfterCreate.meals.find((m) => m.clientRequestId === "req-linked-1");
    expect(persisted?.name).toBe("Rolled Oats");
    const originalUpdatedAt = persisted?.updatedAt;

    // Delete linked Saved Food -> ON DELETE SET NULL without altering updatedAt or snapshot fields
    await repo.deleteSavedFood("demo-food-oats");
    const snapshotAfterFoodDelete = await repo.getDailySnapshot("2026-12-27");
    const unlinked = snapshotAfterFoodDelete.meals.find(
      (m) => m.clientRequestId === "req-linked-1",
    );
    expect(unlinked?.savedFoodId).toBeNull();
    expect(unlinked?.kcal).toBe(195);
    expect(unlinked?.loggedAmount).toBe(50);
    expect(unlinked?.loggedUnit).toBe("g");
    expect(unlinked?.updatedAt).toBe(originalUpdatedAt);

    // Replay same clientRequestId even though demo-food-oats no longer exists -> returns existing meal
    const replayed = await repo.createMeal({
      clientRequestId: "req-linked-1",
      entryDate: "2026-12-27",
      name: "Rolled Oats",
      kcal: 195,
      proteinG: 8.5,
      carbsG: 33.2,
      fatG: 3.5,
      source: "saved_food",
      savedFoodId: "demo-food-oats",
      loggedAmount: 50,
      loggedUnit: "g",
    });
    expect(replayed.id).toBe(persisted?.id);
    expect(replayed.savedFoodId).toBeNull();

    // New clientRequestId with deleted savedFoodId -> 400 FK error
    await expect(
      repo.createMeal({
        clientRequestId: "req-new-missing-fk",
        entryDate: "2026-12-27",
        name: "Rolled Oats",
        kcal: 195,
        proteinG: 8.5,
        carbsG: 33.2,
        fatG: 3.5,
        source: "saved_food",
        savedFoodId: "demo-food-oats",
        loggedAmount: 50,
        loggedUnit: "g",
      }),
    ).rejects.toMatchObject({
      status: 400,
      fieldErrors: { savedFoodId: "Selected Saved Food no longer exists." },
    });

    // Sequential delete then recreate with same clientRequestId succeeds (4A-b strict D1 parity)
    await repo.deleteMeal(linked.id);
    const recreated = await repo.createMeal({
      clientRequestId: "req-linked-1",
      entryDate: "2026-12-27",
      name: "Fresh Meal",
      kcal: 100,
      proteinG: 10,
      carbsG: 10,
      fatG: 2,
      source: "user",
    });
    expect(recreated.id).not.toBe(linked.id);
    expect(recreated.name).toBe("Fresh Meal");

    // Hydration delete-then-recreate + canonical loggedAt
    const hyd1 = await repo.createHydration({
      clientRequestId: "req-hyd-1",
      entryDate: "2026-12-27",
      loggedAt: "2026-12-27T12:00:00Z",
      amountMl: 400,
      source: "manual",
    });
    expect(hyd1.loggedAt).toBe("2026-12-27T12:00:00.000Z");
    await repo.deleteHydration(hyd1.id);
    const hyd2 = await repo.createHydration({
      clientRequestId: "req-hyd-1",
      entryDate: "2026-12-27",
      amountMl: 500,
      source: "quick_add",
    });
    expect(hyd2.id).not.toBe(hyd1.id);
    expect(hyd2.amountMl).toBe(500);

    // 404 on missing update/delete IDs
    await expect(repo.updateMeal("missing-meal", { kcal: 50 })).rejects.toMatchObject({
      status: 404,
    });
    await expect(repo.deleteMeal("missing-meal")).rejects.toMatchObject({ status: 404 });
    await expect(repo.updateHydration("missing-hyd", { amountMl: 200 })).rejects.toMatchObject({
      status: 404,
    });
    await expect(repo.deleteHydration("missing-hyd")).rejects.toMatchObject({ status: 404 });

    // Empty day after deleting all entries on 2026-12-25
    const prevDay = await repo.getDailySnapshot("2026-12-25");
    for (const m of prevDay.meals) await repo.deleteMeal(m.id);
    for (const h of prevDay.hydration) await repo.deleteHydration(h.id);
    const emptyDay = await repo.getDailySnapshot("2026-12-25");
    expect(emptyDay.meals).toEqual([]);
    expect(emptyDay.hydration).toEqual([]);
    expect(emptyDay.summary.totalKcal).toBe(0);
    expect(emptyDay.summary.totalWaterMl).toBe(0);
  });

  it("enforces Saved Foods search length cap, diacritic matching, 404 precedence, 409 fieldErrors.name, self-rename, and merged default-serving rule", async () => {
    const repo = makeRepo();

    // Pre-normalization length cap
    await expect(repo.getSavedFoods("a".repeat(SAVED_FOOD_SEARCH_MAX + 1))).rejects.toMatchObject({
      status: 400,
    });

    // Diacritic-insensitive search matches Açaí Berry Bowl
    const acaiMatches = await repo.getSavedFoods("acai");
    expect(acaiMatches.map((f) => f.id)).toContain("demo-food-acai");

    // Duplicate on create returns 409 with fieldErrors.name
    await expect(
      repo.createSavedFood({
        name: "Acai Berry Bowl",
        referenceAmount: 100,
        referenceUnit: "g",
        kcal: 112,
        proteinG: 2,
        carbsG: 16,
        fatG: 4,
      }),
    ).rejects.toMatchObject({
      status: 409,
      fieldErrors: { name: "A Saved Food with this name already exists." },
    });

    // 404 precedence over 409 collision
    await expect(
      repo.updateSavedFood("non-existent-id", { name: "Rolled Oats" }),
    ).rejects.toMatchObject({ status: 404 });

    // Cross-row collision on update returns 409 with fieldErrors.name
    await expect(
      repo.updateSavedFood("demo-food-acai", { name: "rolled oats" }),
    ).rejects.toMatchObject({
      status: 409,
      fieldErrors: { name: "A Saved Food with this name already exists." },
    });

    // Self-rename changing diacritics/case succeeds
    const renamed = await repo.updateSavedFood("demo-food-acai", { name: "Acai Berry Bowl" });
    expect(renamed.name).toBe("Acai Berry Bowl");
    expect(renamed.normalizedName).toBe("acai berry bowl");

    // Merged partial-PATCH default serving invariant -> 400
    await expect(
      repo.updateSavedFood("demo-food-acai", { defaultServingAmount: null }),
    ).rejects.toMatchObject({
      status: 400,
      fieldErrors: { defaultServingAmount: expect.any(String) },
    });

    // 400 ID validation
    await expect(repo.deleteSavedFood("bad id")).rejects.toMatchObject({ status: 400 });
  });

  it("handles estimateMeal locally (manual, hybrid hit/overflow/miss, ai_only zero-shot, AbortError propagation, and injected EstimationProvider)", async () => {
    const repo = makeRepo();

    // Invalid payload -> 400
    await expect(repo.estimateMeal({ text: "   ", mode: "hybrid" })).rejects.toMatchObject({
      status: 400,
    });

    // Manual mode -> fallbackSuggested: true
    const manualResult = await repo.estimateMeal({ text: "soup", mode: "manual" });
    expect(manualResult.providerId).toBe(MANUAL_PROVIDER_ID);
    expect(manualResult.fallbackSuggested).toBe(true);

    // Hybrid local match (including diacritic query)
    const acaiMatch = await repo.estimateMeal({
      text: "1 serving acai berry bowl",
      mode: "hybrid",
    });
    expect(acaiMatch.providerId).toBe(SAVED_FOODS_LOCAL_PROVIDER_ID);
    expect(acaiMatch.items[0]?.savedFoodId).toBe("demo-food-acai");
    expect(acaiMatch.items[0]?.loggedAmount).toBe(250);

    // Hybrid overflow -> 400 without missing_api_key
    await expect(
      repo.estimateMeal({ text: "50000g rolled oats", mode: "hybrid" }),
    ).rejects.toMatchObject({ status: 400 });

    // Unmatched hybrid without injected provider -> 503 missing_api_key with honest Demo copy
    const missingKeyError = await repo
      .estimateMeal({ text: "2 slices sourdough toast and jam", mode: "hybrid" })
      .catch((error: unknown) => error);
    expect(missingKeyError).toBeInstanceOf(ApiError);
    expect(missingKeyError).toMatchObject({
      status: 503,
      code: "missing_api_key",
      message: expect.stringMatching(/Settings/i),
    });
    expect((missingKeyError as ApiError).message).not.toMatch(/coming soon/i);
    expect((missingKeyError as ApiError).message).not.toMatch(/on this server/i);

    // Already-aborted AbortSignal rejects with raw AbortError (NOT wrapped in ApiError)
    const abortedController = new AbortController();
    abortedController.abort();
    await expect(
      repo.estimateMeal({ text: "50g rolled oats", mode: "hybrid" }, abortedController.signal),
    ).rejects.toSatisfy(
      (error: unknown) =>
        (error instanceof DOMException || error instanceof Error) && error.name === "AbortError",
    );

    // Tightened isAbortError: custom signal.reason propagates, while unrelated errors thrown
    // after signal.aborted are NOT swallowed as aborts; TimeoutError maps to 504.
    const customReason = new Error("custom abort reason");
    const customAbortController = new AbortController();
    const errorAfterAbort = new TypeError("unrelated failure");
    const abortEdgeRepo = makeRepo({
      estimationProvider: {
        id: "abort_edge",
        async estimate(req) {
          if (req.text === "custom-reason") {
            customAbortController.abort(customReason);
            throw customReason;
          }
          if (req.text === "unrelated-after-abort") {
            customAbortController.abort(customReason);
            throw errorAfterAbort;
          }
          throw new EstimationProviderError("timeout", "Timed out.");
        },
      },
    });
    await expect(
      abortEdgeRepo.estimateMeal(
        { text: "custom-reason", mode: "ai_only" },
        customAbortController.signal,
      ),
    ).rejects.toBe(customReason);

    const unrelatedController = new AbortController();
    const unrelatedRepo = makeRepo({
      estimationProvider: {
        id: "unrelated_edge",
        async estimate() {
          unrelatedController.abort(new Error("different reason"));
          throw errorAfterAbort;
        },
      },
    });
    await expect(
      unrelatedRepo.estimateMeal(
        { text: "unrelated-after-abort", mode: "ai_only" },
        unrelatedController.signal,
      ),
    ).rejects.toBe(errorAfterAbort);

    await expect(
      abortEdgeRepo.estimateMeal({ text: "timeout-case", mode: "ai_only" }),
    ).rejects.toMatchObject({ status: 504, code: "timeout" });

    // Lazy buildSavedFoodList("") check: NOT called on hybrid exact hit, overflow, manual, or ai_only.
    const aiOnlyStubRepo = makeRepo({
      estimationProvider: {
        id: "stub_ai",
        async estimate(req) {
          return {
            items: [],
            waterMl: 0,
            providerId: "stub_ai",
            inferredMealSlot: null,
            rawInput: req.text,
            fallbackSuggested: false,
          };
        },
      },
    });
    const buildListSpy = vi.spyOn(
      aiOnlyStubRepo as unknown as { buildSavedFoodList: (q: string) => unknown[] },
      "buildSavedFoodList",
    );
    await aiOnlyStubRepo.estimateMeal({ text: "50g rolled oats", mode: "hybrid" });
    await expect(
      aiOnlyStubRepo.estimateMeal({ text: "50000g rolled oats", mode: "hybrid" }),
    ).rejects.toMatchObject({ status: 400 });
    await aiOnlyStubRepo.estimateMeal({ text: "toast", mode: "manual" });
    await aiOnlyStubRepo.estimateMeal({ text: "50g rolled oats", mode: "ai_only" });
    expect(buildListSpy).not.toHaveBeenCalled();
    buildListSpy.mockRestore();

    // Injected EstimationProvider receives <= 30 candidates on hybrid miss, [] on ai_only, and maps errors
    const providerEstimate = vi.fn<EstimationProvider["estimate"]>(async (req) => {
      if (req.text === "boom-rate") {
        throw new EstimationProviderError("rate_limited", "Too many requests", 42);
      }
      if (req.text === "boom-abort") {
        throw new DOMException("Aborted by caller", "AbortError");
      }
      return {
        items: [],
        waterMl: 250,
        providerId: "byok_gemini",
        inferredMealSlot: null,
        rawInput: req.text,
        fallbackSuggested: false,
      };
    });

    const repoWithProvider = makeRepo({
      estimationProvider: {
        id: "byok_gemini",
        estimate: providerEstimate,
      },
    });

    for (let i = 0; i < 35; i += 1) {
      await repoWithProvider.createSavedFood({
        name: `Extra Food ${i}`,
        referenceAmount: 100,
        referenceUnit: "g",
        kcal: 100,
        proteinG: 5,
        carbsG: 10,
        fatG: 3,
      });
    }

    const aiHit = await repoWithProvider.estimateMeal({
      text: "glass of sparkling water",
      mode: "hybrid",
    });
    expect(aiHit.providerId).toBe("byok_gemini");
    expect(providerEstimate.mock.calls[0]?.[0].savedFoods).toHaveLength(ESTIMATION_MAX_CANDIDATES);

    await repoWithProvider.estimateMeal({ text: "rolled oats", mode: "ai_only" });
    expect(providerEstimate.mock.calls[1]?.[0].savedFoods).toEqual([]);

    await expect(
      repoWithProvider.estimateMeal({ text: "boom-rate", mode: "hybrid" }),
    ).rejects.toMatchObject({
      status: 429,
      retryAfterSeconds: 42,
      code: "rate_limited",
    });

    await expect(
      repoWithProvider.estimateMeal({ text: "boom-abort", mode: "hybrid" }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        (error instanceof DOMException || error instanceof Error) && error.name === "AbortError",
    );
  });

  it("gates searchPublicFoods behind enablePublicDatasets, filters barcode/text in RAM, respects abort, and makes zero fetch calls", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const repo = makeRepo();

    await expect(repo.searchPublicFoods({ q: "oats" })).rejects.toMatchObject({
      status: 403,
      code: "public_datasets_disabled",
    });

    await repo.updateSettings({
      dailyKcalTarget: 2200,
      dailyProteinTargetG: 160,
      dailyCarbsTargetG: 230,
      dailyFatTargetG: 70,
      dailyWaterTargetMl: 2500,
      timezone: "UTC",
      defaultEstimationMode: "hybrid",
      enablePublicDatasets: true,
    });

    const barcodeHit = await repo.searchPublicFoods({ q: "3017620422003" });
    expect(barcodeHit.items).toHaveLength(1);
    expect(barcodeHit.items[0]?.name).toBe("Hazelnut Cocoa Spread");

    const mlHit = await repo.searchPublicFoods({ q: "honey", provider: "open_food_facts" });
    expect(mlHit.items.some((item) => item.referenceUnit === "ml")).toBe(true);

    const aborted = new AbortController();
    aborted.abort(new DOMException("Cancelled", "AbortError"));
    await expect(repo.searchPublicFoods({ q: "oats" }, aborted.signal)).rejects.toSatisfy(
      (err: unknown) => err instanceof Error || err instanceof DOMException,
    );

    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
