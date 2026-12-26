import { describe, expect, it } from "vite-plus/test";
import {
  CreateMealRequestSchema,
  DailySnapshotSchema,
  IsoDateSchema,
  MealEntrySchema,
  MealIdSchema,
  UpdateMealRequestSchema,
  compareMealEntries,
  extractMealFieldErrors,
  normalizeCreateMealPayload,
  normalizeUpdateMealPayload,
} from "./diary.ts";
import { DEFAULT_USER_SETTINGS } from "./settings.ts";

describe("shared diary Zod v4 schemas", () => {
  const validCreatePayload = {
    clientRequestId: "11111111-1111-4111-8111-111111111111",
    entryDate: "2026-06-15",
    name: "Greek yogurt bowl",
    kcal: 320,
    proteinG: 24.5,
    carbsG: 32,
    fatG: 9,
  };

  it("validates IsoDateSchema and MealIdSchema strictly", () => {
    expect(IsoDateSchema.safeParse("2026-06-15").success).toBe(true);
    expect(IsoDateSchema.safeParse("2024-02-29").success).toBe(true);
    expect(IsoDateSchema.safeParse("2026-02-31").success).toBe(false);
    expect(IsoDateSchema.safeParse("").success).toBe(false);

    expect(MealIdSchema.safeParse("meal-123").success).toBe(true);
    expect(MealIdSchema.safeParse("11111111-1111-4111-8111-111111111111").success).toBe(true);
    expect(MealIdSchema.safeParse("").success).toBe(false);
    expect(MealIdSchema.safeParse("   ").success).toBe(false);
    expect(MealIdSchema.safeParse("has space").success).toBe(false);
    expect(MealIdSchema.safeParse("a".repeat(129)).success).toBe(false);
  });

  it("applies CreateMealRequestSchema defaults and rejects invalid fields or unknown keys", () => {
    const parsed = CreateMealRequestSchema.parse(validCreatePayload);
    expect(parsed).toEqual({
      clientRequestId: "11111111-1111-4111-8111-111111111111",
      entryDate: "2026-06-15",
      mealSlot: null,
      name: "Greek yogurt bowl",
      kcal: 320,
      proteinG: 24.5,
      carbsG: 32,
      fatG: 9,
      source: "user",
      assumption: null,
      rawInput: null,
      savedFoodId: null,
      loggedAmount: null,
      loggedUnit: null,
    });

    expect(
      CreateMealRequestSchema.parse({
        ...validCreatePayload,
        source: "estimated",
        mealSlot: "breakfast",
        loggedAt: "2026-06-15T07:30:00.000Z",
        assumption: "  200g plain yogurt  ",
      }),
    ).toMatchObject({
      source: "estimated",
      mealSlot: "breakfast",
      loggedAt: "2026-06-15T07:30:00.000Z",
      assumption: "200g plain yogurt",
    });

    const invalidCases: unknown[] = [
      { ...validCreatePayload, name: "   " },
      { ...validCreatePayload, entryDate: "2026-02-31" },
      { ...validCreatePayload, kcal: -1 },
      { ...validCreatePayload, kcal: 20001 },
      { ...validCreatePayload, kcal: 100.5 },
      { ...validCreatePayload, proteinG: -0.1 },
      { ...validCreatePayload, carbsG: 2000.1 },
      { ...validCreatePayload, fatG: Number.NaN },
      { ...validCreatePayload, mealSlot: "brunch" },
      { ...validCreatePayload, source: "ai" },
      { ...validCreatePayload, loggedAt: "not-a-datetime" },
      { ...validCreatePayload, unknownField: true },
      { ...validCreatePayload, loggedAmount: 100 },
      { ...validCreatePayload, loggedUnit: "g" },
      { ...validCreatePayload, loggedAmount: 100, loggedUnit: null },
      { ...validCreatePayload, loggedAmount: 0, loggedUnit: "g" },
      // Amendment #8: savedFoodId requires source === "saved_food" on create.
      { ...validCreatePayload, savedFoodId: "sf-1", source: "user" },
      { ...validCreatePayload, savedFoodId: "sf-1", source: "estimated" },
    ];

    for (const candidate of invalidCases) {
      expect(
        CreateMealRequestSchema.safeParse(candidate).success,
        `expected invalid payload: ${JSON.stringify(candidate)}`,
      ).toBe(false);
    }
  });

  it("validates partial UpdateMealRequestSchema and rejects empty or immutable fields", () => {
    expect(UpdateMealRequestSchema.parse({ mealSlot: null })).toEqual({ mealSlot: null });
    expect(UpdateMealRequestSchema.parse({ entryDate: "2026-06-14", kcal: 0 })).toEqual({
      entryDate: "2026-06-14",
      kcal: 0,
    });

    const invalidUpdates: unknown[] = [
      {},
      { name: undefined },
      { id: "other" },
      { clientRequestId: "other" },
      { source: "estimated" },
      { rawInput: "changed" },
      { createdAt: "2026-06-15T00:00:00.000Z" },
      { updatedAt: "2026-06-15T00:00:00.000Z" },
      { entryDate: "2026-02-31" },
      { name: "   " },
      // 4B-i immutable savedFoodId and mixed loggedAmount/loggedUnit pairs.
      { savedFoodId: "sf-1" },
      { loggedAmount: 100 },
      { loggedUnit: "g" },
      { loggedAmount: 100, loggedUnit: null },
      { loggedAmount: null, loggedUnit: "g" },
      { loggedAmount: 0, loggedUnit: "g" },
    ];

    for (const candidate of invalidUpdates) {
      expect(
        UpdateMealRequestSchema.safeParse(candidate).success,
        `expected invalid patch: ${JSON.stringify(candidate)}`,
      ).toBe(false);
    }

    // Valid 4B-i UpdateMealRequestSchema pair states.
    expect(UpdateMealRequestSchema.parse({ loggedAmount: 150, loggedUnit: "g" })).toEqual({
      loggedAmount: 150,
      loggedUnit: "g",
    });
    expect(UpdateMealRequestSchema.parse({ loggedAmount: null, loggedUnit: null })).toEqual({
      loggedAmount: null,
      loggedUnit: null,
    });
    expect(
      MealEntrySchema.safeParse({
        id: "m-deleted-sf",
        clientRequestId: "11111111-1111-4111-8111-111111111111",
        entryDate: "2026-06-15",
        loggedAt: "2026-06-15T08:00:00.000Z",
        mealSlot: "breakfast",
        name: "Deleted Food Snapshot",
        kcal: 157,
        proteinG: 13.9,
        carbsG: 0.8,
        fatG: 10.5,
        source: "saved_food",
        assumption: null,
        rawInput: null,
        createdAt: "2026-06-15T08:00:00.000Z",
        updatedAt: "2026-06-15T08:00:00.000Z",
        savedFoodId: null,
        loggedAmount: 110,
        loggedUnit: "g",
      }).success,
    ).toBe(true);

    // Persisted MealEntrySchema enforces (loggedAmount === null) === (loggedUnit === null).
    const basePersistedMeal = {
      id: "m-half-null",
      clientRequestId: "11111111-1111-4111-8111-111111111111",
      entryDate: "2026-06-15",
      loggedAt: "2026-06-15T08:00:00.000Z",
      mealSlot: "breakfast" as const,
      name: "Bad Snapshot",
      kcal: 157,
      proteinG: 13.9,
      carbsG: 0.8,
      fatG: 10.5,
      source: "saved_food" as const,
      assumption: null,
      rawInput: null,
      createdAt: "2026-06-15T08:00:00.000Z",
      updatedAt: "2026-06-15T08:00:00.000Z",
      savedFoodId: null,
    };
    expect(
      MealEntrySchema.safeParse({ ...basePersistedMeal, loggedAmount: 110, loggedUnit: null })
        .success,
    ).toBe(false);
    expect(
      MealEntrySchema.safeParse({ ...basePersistedMeal, loggedAmount: null, loggedUnit: "g" })
        .success,
    ).toBe(false);
  });

  it("validates DailySnapshotSchema with populated HydrationEntry items and rejects malformed hydration entries", () => {
    const validSnapshot = {
      date: "2026-06-15",
      meals: [],
      hydration: [
        {
          id: "h1",
          clientRequestId: "22222222-2222-4222-8222-222222222222",
          entryDate: "2026-06-15",
          loggedAt: "2026-06-15T08:00:00.000Z",
          amountMl: 250,
          source: "quick_add",
          createdAt: "2026-06-15T08:00:00.000Z",
          updatedAt: "2026-06-15T08:00:00.000Z",
        },
      ],
      settings: DEFAULT_USER_SETTINGS,
      summary: {
        entryDate: "2026-06-15",
        totalKcal: 0,
        totalProteinG: 0,
        totalCarbsG: 0,
        totalFatG: 0,
        totalWaterMl: 250,
        kcalTarget: 2000,
        proteinTargetG: 150,
        carbsTargetG: 220,
        fatTargetG: 70,
        waterTargetMl: 2000,
      },
    };

    expect(DailySnapshotSchema.safeParse(validSnapshot).success).toBe(true);
    expect(
      DailySnapshotSchema.safeParse({
        ...validSnapshot,
        hydration: [{ id: "h1", amountMl: 250 }],
      }).success,
    ).toBe(false);
  });

  it("normalizes -0 and empty optional strings, extracts field errors, and orders meals deterministically", () => {
    const normalizedCreate = normalizeCreateMealPayload(
      CreateMealRequestSchema.parse({
        ...validCreatePayload,
        loggedAt: "2026-06-15T10:00:00Z",
        kcal: -0,
        proteinG: -0,
        carbsG: -0,
        fatG: -0,
        assumption: "   ",
        rawInput: "",
      }),
    );
    expect(normalizedCreate.loggedAt).toBe("2026-06-15T10:00:00.000Z");
    expect(Object.is(normalizedCreate.kcal, 0)).toBe(true);
    expect(Object.is(normalizedCreate.proteinG, 0)).toBe(true);
    expect(Object.is(normalizedCreate.carbsG, 0)).toBe(true);
    expect(Object.is(normalizedCreate.fatG, 0)).toBe(true);
    expect(normalizedCreate.assumption).toBeNull();
    expect(normalizedCreate.rawInput).toBeNull();

    const normalizedUpdate = normalizeUpdateMealPayload(
      UpdateMealRequestSchema.parse({
        loggedAt: "2026-06-15T10:00:00Z",
        proteinG: -0,
        assumption: "  ",
      }),
    );
    expect(normalizedUpdate.loggedAt).toBe("2026-06-15T10:00:00.000Z");
    expect(Object.is(normalizedUpdate.proteinG, 0)).toBe(true);
    expect(normalizedUpdate.assumption).toBeNull();

    // Canonicalized 10:00:00.000Z sorts BEFORE 10:00:00.500Z under ASCII comparison.
    expect(
      compareMealEntries(
        {
          id: "earlier",
          loggedAt: normalizedCreate.loggedAt as string,
          createdAt: "2026-06-15T10:00:00.000Z",
        },
        {
          id: "later",
          loggedAt: "2026-06-15T10:00:00.500Z",
          createdAt: "2026-06-15T10:00:00.500Z",
        },
      ),
    ).toBe(-1);

    const failed = CreateMealRequestSchema.safeParse({
      ...validCreatePayload,
      name: "",
      kcal: -5,
    });
    expect(failed.success).toBe(false);
    if (failed.success) {
      throw new Error("Expected failure");
    }
    const extracted = extractMealFieldErrors(failed.error);
    expect(extracted.fieldErrors?.name).toBeTruthy();
    expect(extracted.fieldErrors?.kcal).toBeTruthy();

    const ordered = [
      {
        id: "b",
        loggedAt: "2026-06-15T12:00:00.000Z",
        createdAt: "2026-06-15T12:00:00.000Z",
      },
      {
        id: "a",
        loggedAt: "2026-06-15T12:00:00.000Z",
        createdAt: "2026-06-15T12:00:00.000Z",
      },
      {
        id: "c",
        loggedAt: "2026-06-15T08:00:00.000Z",
        createdAt: "2026-06-15T08:00:00.000Z",
      },
    ].sort(compareMealEntries);

    expect(ordered.map((entry) => entry.id)).toEqual(["c", "a", "b"]);
  });
});
