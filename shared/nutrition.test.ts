import { describe, expect, it } from "vite-plus/test";
import { DEFAULT_USER_SETTINGS } from "./settings.ts";
import {
  checkMacroCalorieConsistency,
  computeDailySummary,
  formatLocalTime,
  getDefaultMealSlotForTime,
  getLocalDateString,
  isValidIsoDate,
  resolveServingMultiplierAmount,
  roundAmount,
  roundMacroG,
  scaleSavedFoodNutrition,
  shiftIsoDate,
} from "./nutrition.ts";

describe("shared deterministic nutrition helpers", () => {
  it("rounds macros to 0.1 g without IEEE-754 drift, NaN on tiny values, or -0", () => {
    expect(roundMacroG(1e-7)).toBe(0);
    expect(Number.isNaN(roundMacroG(1e-7))).toBe(false);
    expect(roundMacroG(0.1 + 0.2)).toBe(0.3);
    expect(roundMacroG(1.15)).toBe(1.2);
    expect(roundMacroG(100.15)).toBe(100.2);
    expect(Object.is(roundMacroG(-0), 0)).toBe(true);
    expect(roundMacroG(Number.NaN)).toBe(0);
    expect(roundMacroG(Number.POSITIVE_INFINITY)).toBe(0);
    expect(roundMacroG(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(roundMacroG(1e21)).toBe(1e21);
    expect(Number.isNaN(roundMacroG(1e21))).toBe(false);
  });

  it("computes deterministic DailySummary totals rounding macros once at the aggregate level", () => {
    const emptySummary = computeDailySummary("2026-06-15", [], [], DEFAULT_USER_SETTINGS);
    expect(emptySummary).toEqual({
      entryDate: "2026-06-15",
      totalKcal: 0,
      totalProteinG: 0,
      totalCarbsG: 0,
      totalFatG: 0,
      totalWaterMl: 0,
      kcalTarget: DEFAULT_USER_SETTINGS.dailyKcalTarget,
      proteinTargetG: DEFAULT_USER_SETTINGS.dailyProteinTargetG,
      carbsTargetG: DEFAULT_USER_SETTINGS.dailyCarbsTargetG,
      fatTargetG: DEFAULT_USER_SETTINGS.dailyFatTargetG,
      waterTargetMl: DEFAULT_USER_SETTINGS.dailyWaterTargetMl,
    });

    const summary = computeDailySummary(
      "2026-06-15",
      [
        { kcal: 120, proteinG: 0.14, carbsG: 10.1, fatG: 0.15 },
        { kcal: 230, proteinG: 0.14, carbsG: 20.2, fatG: 100.15 },
        { kcal: 50, proteinG: 0.14, carbsG: 0.0, fatG: 0.0 },
      ],
      [],
      {
        ...DEFAULT_USER_SETTINGS,
        dailyKcalTarget: 2200,
        dailyProteinTargetG: 160,
        dailyCarbsTargetG: 240,
        dailyFatTargetG: 70,
        dailyWaterTargetMl: 2500,
      },
    );

    expect(summary).toEqual({
      entryDate: "2026-06-15",
      totalKcal: 400,
      // 0.14 * 3 = 0.42 -> 0.4 (NOT 0.1 * 3 = 0.3)
      totalProteinG: 0.4,
      totalCarbsG: 30.3,
      totalFatG: 100.3,
      totalWaterMl: 0,
      kcalTarget: 2200,
      proteinTargetG: 160,
      carbsTargetG: 240,
      fatTargetG: 70,
      waterTargetMl: 2500,
    });

    const hydrationSummary = computeDailySummary(
      "2026-06-15",
      [],
      [{ amountMl: 6000 }, { amountMl: 5000 }, { amountMl: 250 }],
      {
        ...DEFAULT_USER_SETTINGS,
        dailyWaterTargetMl: 0,
      },
    );

    expect(hydrationSummary.totalWaterMl).toBe(11250);
    expect(hydrationSummary.waterTargetMl).toBe(0);

    const negZeroSummary = computeDailySummary("2026-06-15", [], [{ amountMl: -0 }], {
      ...DEFAULT_USER_SETTINGS,
      dailyWaterTargetMl: 2000,
    });
    expect(Object.is(negZeroSummary.totalWaterMl, 0)).toBe(true);
  });

  it("applies exact 4-4-9 Macro Consistency Warning formula and thresholds", () => {
    expect(checkMacroCalorieConsistency(0, 0, 0, 0)).toEqual({
      expectedKcal: 0,
      deltaKcal: 0,
      discrepancyRatio: 0,
      hasWarning: false,
    });

    expect(checkMacroCalorieConsistency(49, 0, 0, 0)).toEqual({
      expectedKcal: 0,
      deltaKcal: 49,
      discrepancyRatio: 0,
      hasWarning: false,
    });

    expect(checkMacroCalorieConsistency(50, 0, 0, 0)).toEqual({
      expectedKcal: 0,
      deltaKcal: 50,
      discrepancyRatio: 1,
      hasWarning: true,
    });

    // Exact 15% boundaries must NOT warn (strict > 0.15).
    expect(checkMacroCalorieConsistency(100, 10, 0, 5)).toEqual({
      expectedKcal: 85,
      deltaKcal: 15,
      discrepancyRatio: 0.15,
      hasWarning: false,
    });
    expect(checkMacroCalorieConsistency(100, 10.75, 0, 8)).toEqual({
      expectedKcal: 115,
      deltaKcal: 15,
      discrepancyRatio: 0.15,
      hasWarning: false,
    });

    // Slightly above 15%.
    const slightlyOver = checkMacroCalorieConsistency(100, 21, 0, 0);
    expect(slightlyOver.expectedKcal).toBe(84);
    expect(slightlyOver.deltaKcal).toBe(16);
    expect(slightlyOver.discrepancyRatio).toBeCloseTo(0.16, 6);
    expect(slightlyOver.hasWarning).toBe(true);

    // Alcohol edge case: dry red wine.
    const wine = checkMacroCalorieConsistency(125, 0.1, 3.8, 0);
    expect(wine.expectedKcal).toBe(16);
    expect(wine.deltaKcal).toBe(109);
    expect(wine.discrepancyRatio).toBeCloseTo(0.8752, 6);
    expect(wine.hasWarning).toBe(true);

    // High-fiber edge case: oat bran.
    const oatBran = checkMacroCalorieConsistency(100, 6, 30, 1);
    expect(oatBran.expectedKcal).toBe(153);
    expect(oatBran.deltaKcal).toBe(53);
    expect(oatBran.discrepancyRatio).toBeCloseTo(0.53, 6);
    expect(oatBran.hasWarning).toBe(true);
  });

  it("validates strict calendar YYYY-MM-DD dates and shifts across leap days and year boundaries", () => {
    for (const valid of ["2026-12-20", "2024-02-29", "2000-02-29", "1900-01-01"]) {
      expect(isValidIsoDate(valid), `expected ${valid} to be valid`).toBe(true);
    }

    for (const invalid of [
      "",
      "2026-02-31",
      "2026-02-29",
      "1900-02-29",
      "2026-04-31",
      "2026-13-01",
      "2026-00-01",
      "2026-1-5",
      "not-a-date",
      "2026-12-20T00:00:00Z",
    ]) {
      expect(isValidIsoDate(invalid), `expected ${invalid} to be rejected`).toBe(false);
    }

    expect(shiftIsoDate("2024-02-28", 1)).toBe("2024-02-29");
    expect(shiftIsoDate("2026-03-01", -1)).toBe("2026-02-28");
    expect(shiftIsoDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftIsoDate("2027-01-01", -1)).toBe("2026-12-31");
    expect(() => shiftIsoDate("2026-02-31", 1)).toThrow(/Invalid ISO date/i);
  });

  it("formats local dates in IANA time zones around midnight and falls back safely to UTC", () => {
    // 2026-06-15 22:30 UTC is 2026-06-16 00:30 in Europe/Rome (CEST, UTC+2)
    expect(getLocalDateString(new Date("2026-06-15T22:30:00.000Z"))).toBe("2026-06-15");
    expect(getLocalDateString(new Date("2026-06-15T22:30:00.000Z"), "UTC")).toBe("2026-06-15");
    expect(getLocalDateString(new Date("2026-06-15T22:30:00.000Z"), "Europe/Rome")).toBe(
      "2026-06-16",
    );

    // 2026-06-15 00:30 UTC is 2026-06-14 20:30 in America/New_York (EDT, UTC-4)
    expect(getLocalDateString(new Date("2026-06-15T00:30:00.000Z"), "America/New_York")).toBe(
      "2026-06-14",
    );

    expect(getLocalDateString(new Date("2026-06-15T22:30:00.000Z"), "Invalid/Zone")).toBe(
      "2026-06-15",
    );

    expect(formatLocalTime("2026-06-15T22:30:00.000Z", "Europe/Rome")).toBe("00:30");
    expect(formatLocalTime("2026-06-15T00:30:00.000Z", "America/New_York")).toBe("20:30");
    expect(formatLocalTime("2026-06-15T22:30:00.000Z", "Invalid/Zone")).toBe("22:30");
  });

  it("selects smart default Meal Slots across all local-time buckets using h23", () => {
    const cases: Array<[string, string, string]> = [
      ["2026-06-15T00:30:00.000Z", "UTC", "snack"],
      ["2026-06-15T04:59:00.000Z", "UTC", "snack"],
      ["2026-06-15T05:00:00.000Z", "UTC", "breakfast"],
      ["2026-06-15T10:59:00.000Z", "UTC", "breakfast"],
      ["2026-06-15T11:00:00.000Z", "UTC", "lunch"],
      ["2026-06-15T14:59:00.000Z", "UTC", "lunch"],
      ["2026-06-15T15:00:00.000Z", "UTC", "snack"],
      ["2026-06-15T17:59:00.000Z", "UTC", "snack"],
      ["2026-06-15T18:00:00.000Z", "UTC", "dinner"],
      ["2026-06-15T21:59:00.000Z", "UTC", "dinner"],
      ["2026-06-15T22:00:00.000Z", "UTC", "snack"],
      // Timezone shift: 22:30 UTC is 00:30 (snack) in Rome and 18:30 (dinner) in New York.
      ["2026-06-15T22:30:00.000Z", "Europe/Rome", "snack"],
      ["2026-06-15T22:30:00.000Z", "America/New_York", "dinner"],
    ];

    for (const [iso, tz, expected] of cases) {
      expect(getDefaultMealSlotForTime(new Date(iso), tz), `${iso} in ${tz}`).toBe(expected);
    }
  });

  it("scales Saved Food nutrition deterministically, handles serving multipliers, float drift, and zero-value foods", () => {
    expect(
      scaleSavedFoodNutrition(
        { referenceAmount: 100, kcal: 389, proteinG: 16.9, carbsG: 66.3, fatG: 6.9 },
        200,
      ),
    ).toEqual({
      kcal: 778,
      proteinG: 33.8,
      carbsG: 132.6,
      fatG: 13.8,
      scaleFactor: 2,
      loggedAmount: 200,
    });

    // Non-100 base scaling: 90 g from 60 g reference bar.
    expect(
      scaleSavedFoodNutrition(
        { referenceAmount: 60, kcal: 210, proteinG: 20, carbsG: 22, fatG: 6 },
        90,
      ),
    ).toEqual({
      kcal: 315,
      proteinG: 30,
      carbsG: 33,
      fatG: 9,
      scaleFactor: 1.5,
      loggedAmount: 90,
    });

    // Serving multiplier: 2 large eggs x 55 g = 110 g from 100 g egg base.
    const eggAmount = resolveServingMultiplierAmount(2, 55);
    expect(eggAmount).toBe(110);
    expect(
      scaleSavedFoodNutrition(
        { referenceAmount: 100, kcal: 143, proteinG: 12.6, carbsG: 0.7, fatG: 9.5 },
        eggAmount,
      ),
    ).toEqual({
      kcal: 157,
      proteinG: 13.9,
      carbsG: 0.8,
      fatG: 10.5,
      scaleFactor: 1.1,
      loggedAmount: 110,
    });

    // Floating-point drift guard.
    expect(resolveServingMultiplierAmount(3, 0.1)).toBe(0.3);
    expect(roundAmount(0.1 + 0.2)).toBe(0.3);
    expect(Object.is(roundAmount(-0), 0)).toBe(true);
    expect(roundAmount(Number.NaN)).toBe(0);
    expect(roundAmount(1e21)).toBe(1e21);

    // Zero-value food scales to positive 0 (never -0).
    const zeroScaled = scaleSavedFoodNutrition(
      { referenceAmount: 250, kcal: -0, proteinG: -0, carbsG: 0, fatG: 0 },
      500,
    );
    expect(Object.is(zeroScaled.kcal, 0)).toBe(true);
    expect(Object.is(zeroScaled.proteinG, 0)).toBe(true);
    expect(Object.is(zeroScaled.carbsG, 0)).toBe(true);
    expect(Object.is(zeroScaled.fatG, 0)).toBe(true);

    // 4-4-9 threshold crossing when scaled up: 49 kcal / 100 g -> 98 kcal / 200 g.
    expect(checkMacroCalorieConsistency(49, 0, 0, 0).hasWarning).toBe(false);
    const crossed = scaleSavedFoodNutrition(
      { referenceAmount: 100, kcal: 49, proteinG: 0, carbsG: 0, fatG: 0 },
      200,
    );
    expect(
      checkMacroCalorieConsistency(crossed.kcal, crossed.proteinG, crossed.carbsG, crossed.fatG)
        .hasWarning,
    ).toBe(true);

    // Invalid inputs throw RangeError rather than producing NaN or Infinity.
    for (const invalid of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        scaleSavedFoodNutrition(
          { referenceAmount: 100, kcal: 100, proteinG: 10, carbsG: 10, fatG: 2 },
          invalid,
        ),
      ).toThrow(RangeError);
      expect(() =>
        scaleSavedFoodNutrition(
          { referenceAmount: invalid, kcal: 100, proteinG: 10, carbsG: 10, fatG: 2 },
          100,
        ),
      ).toThrow(RangeError);
      expect(() => resolveServingMultiplierAmount(invalid, 55)).toThrow(RangeError);
      expect(() => resolveServingMultiplierAmount(2, invalid)).toThrow(RangeError);
    }
    expect(() =>
      scaleSavedFoodNutrition(
        { referenceAmount: 100, kcal: Number.NaN, proteinG: 10, carbsG: 10, fatG: 2 },
        100,
      ),
    ).toThrow(RangeError);
  });
});
