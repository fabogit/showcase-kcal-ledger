import { describe, expect, it } from "vite-plus/test";
import type { SavedFoodCandidate } from "../../shared/estimation.ts";
import { matchSavedFoodCandidate, parseSavedFoodQuery } from "./savedFoodMatcher.ts";

const OATS: SavedFoodCandidate = {
  id: "sf-oats",
  name: "Rolled Oats",
  normalizedName: "rolled oats",
  referenceAmount: 100,
  referenceUnit: "g",
  defaultServingAmount: null,
  defaultServingLabel: null,
  kcal: 389,
  proteinG: 16.9,
  carbsG: 66.3,
  fatG: 6.9,
};

const EGG: SavedFoodCandidate = {
  id: "sf-egg",
  name: "Large Egg",
  normalizedName: "large egg",
  referenceAmount: 100,
  referenceUnit: "g",
  defaultServingAmount: 55,
  defaultServingLabel: "large egg",
  kcal: 143,
  proteinG: 12.6,
  carbsG: 0.7,
  fatG: 9.5,
};

const CAFFE: SavedFoodCandidate = {
  id: "sf-caffe",
  name: "Caffè",
  normalizedName: "caffe",
  referenceAmount: 30,
  referenceUnit: "ml",
  defaultServingAmount: null,
  defaultServingLabel: null,
  kcal: 2,
  proteinG: 0.1,
  carbsG: 0,
  fatG: 0,
};

const OLIVE_OIL: SavedFoodCandidate = {
  id: "sf-oil",
  name: "Olive Oil",
  normalizedName: "olive oil",
  referenceAmount: 100,
  referenceUnit: "g",
  defaultServingAmount: null,
  defaultServingLabel: null,
  kcal: 884,
  proteinG: 0,
  carbsG: 0,
  fatG: 100,
};

describe("worker/estimation/savedFoodMatcher", () => {
  it("parses bare names, prefix/suffix unit quantities, and rejects composite inputs (EN + IT)", () => {
    expect(parseSavedFoodQuery("  Caffè  ")).toEqual({
      normalizedName: "caffe",
      explicitAmount: null,
      explicitUnit: null,
    });
    expect(parseSavedFoodQuery("200g rolled oats")).toEqual({
      normalizedName: "rolled oats",
      explicitAmount: 200,
      explicitUnit: "g",
    });
    expect(parseSavedFoodQuery("150 ml of caffè")).toEqual({
      normalizedName: "caffe",
      explicitAmount: 150,
      explicitUnit: "ml",
    });
    expect(parseSavedFoodQuery("rolled oats 2 servings")).toEqual({
      normalizedName: "rolled oats",
      explicitAmount: 2,
      explicitUnit: "serving",
    });

    // Multi-item English & Italian hints must return null (route to Gemini)
    expect(parseSavedFoodQuery("rolled oats and milk")).toBeNull();
    expect(parseSavedFoodQuery("rolled oats with berries")).toBeNull();
    expect(parseSavedFoodQuery("uova e pane")).toBeNull();
    expect(parseSavedFoodQuery("pasta con olio")).toBeNull();
    expect(parseSavedFoodQuery("eggs, toast")).toBeNull();
    expect(parseSavedFoodQuery("oats + banana")).toBeNull();
    expect(parseSavedFoodQuery("0 g rolled oats")).toBeNull();
    expect(parseSavedFoodQuery("-50 g rolled oats")).toBeNull();
  });

  it("resolves bare match using defaultServingAmount when set (D4-a) and referenceAmount otherwise", () => {
    const eggQuery = parseSavedFoodQuery("Large Egg");
    expect(eggQuery).not.toBeNull();
    const eggResult = matchSavedFoodCandidate(EGG, eggQuery!, "breakfast");
    expect(eggResult).toMatchObject({
      kind: "match",
      item: {
        name: "Large Egg",
        kcal: 79,
        proteinG: 6.9,
        carbsG: 0.4,
        fatG: 5.2,
        source: "saved_food",
        mealSlot: "breakfast",
        confidence: "high",
        savedFoodId: "sf-egg",
        loggedAmount: 55,
        loggedUnit: "g",
      },
    });

    const oatsQuery = parseSavedFoodQuery("rolled oats");
    expect(oatsQuery).not.toBeNull();
    const oatsResult = matchSavedFoodCandidate(OATS, oatsQuery!, "snack");
    expect(oatsResult).toMatchObject({
      kind: "match",
      item: {
        kcal: 389,
        loggedAmount: 100,
        loggedUnit: "g",
      },
    });

    const caffeQuery = parseSavedFoodQuery("  Caffè  ");
    expect(caffeQuery).not.toBeNull();
    const caffeResult = matchSavedFoodCandidate(CAFFE, caffeQuery!, "breakfast");
    expect(caffeResult).toMatchObject({
      kind: "match",
      item: {
        name: "Caffè",
        loggedAmount: 30,
        loggedUnit: "ml",
      },
    });
  });

  it("scales explicit unit matches deterministically and rejects plural food-name stemming (Amendment #2)", () => {
    const scaledQuery = parseSavedFoodQuery("200 g rolled oats");
    const scaledResult = matchSavedFoodCandidate(OATS, scaledQuery!, "breakfast");
    expect(scaledResult).toMatchObject({
      kind: "match",
      item: {
        kcal: 778,
        proteinG: 33.8,
        carbsG: 132.6,
        fatG: 13.8,
        loggedAmount: 200,
        loggedUnit: "g",
      },
    });

    // Serving multiplier against Saved Food with defaultServingAmount
    const eggServingsQuery = parseSavedFoodQuery("2 servings large egg");
    const eggServingsResult = matchSavedFoodCandidate(EGG, eggServingsQuery!, "breakfast");
    expect(eggServingsResult).toMatchObject({
      kind: "match",
      item: {
        loggedAmount: 110,
        loggedUnit: "g",
        kcal: 157,
        assumption: expect.stringContaining("large egg"),
      },
    });

    // NO plural stemming: "2 large eggs" must NOT normalize to "large egg"
    const pluralQuery = parseSavedFoodQuery("2 large eggs");
    expect(pluralQuery?.normalizedName).toBe("2 large eggs");
    expect(matchSavedFoodCandidate(EGG, pluralQuery!, "breakfast")).toEqual({ kind: "miss" });

    // Unit mismatch -> miss
    const wrongUnitQuery = parseSavedFoodQuery("200 ml rolled oats");
    expect(matchSavedFoodCandidate(OATS, wrongUnitQuery!, "breakfast")).toEqual({ kind: "miss" });

    // Serving unit when no defaultServingAmount and referenceUnit !== 'serving' -> miss
    const oatsServingQuery = parseSavedFoodQuery("2 servings rolled oats");
    expect(matchSavedFoodCandidate(OATS, oatsServingQuery!, "breakfast")).toEqual({ kind: "miss" });
  });

  it("returns deterministic overflow instead of falling through to Gemini (Amendment #2)", () => {
    const overflowQuery = parseSavedFoodQuery("3000 g olive oil");
    expect(overflowQuery).not.toBeNull();
    const result = matchSavedFoodCandidate(OLIVE_OIL, overflowQuery!, "lunch");
    expect(result).toMatchObject({
      kind: "overflow",
      message: expect.stringContaining("20000"),
    });
  });
});
