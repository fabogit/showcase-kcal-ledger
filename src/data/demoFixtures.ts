import type { MealEntry } from "../../shared/diary.ts";
import type { HydrationEntry } from "../../shared/hydration.ts";
import {
  checkMacroCalorieConsistency,
  getLocalDateString,
  scaleSavedFoodNutrition,
  shiftIsoDate,
} from "../../shared/nutrition.ts";
import { canonicalizeIsoDateTime } from "../../shared/primitives.ts";
import type { PublicFoodCandidate } from "../../shared/publicFoods.ts";
import { normalizeSavedFoodName, type SavedFood } from "../../shared/savedFoods.ts";
import type { UserSettings } from "../../shared/settings.ts";

export interface DemoSeedState {
  readonly settings: UserSettings;
  readonly savedFoods: SavedFood[];
  readonly meals: MealEntry[];
  readonly hydration: HydrationEntry[];
}

export const DEMO_BASE_SETTINGS: Omit<UserSettings, "updatedAt"> = {
  dailyKcalTarget: 2200,
  dailyProteinTargetG: 160,
  dailyCarbsTargetG: 230,
  dailyFatTargetG: 70,
  dailyWaterTargetMl: 2500,
  timezone: "UTC",
  defaultEstimationMode: "hybrid",
  enablePublicDatasets: false,
};

function makeDemoPublicFood(
  input: Omit<PublicFoodCandidate, "referenceAmount" | "macroConsistency">,
): PublicFoodCandidate {
  return {
    ...input,
    referenceAmount: 100,
    macroConsistency: checkMacroCalorieConsistency(
      input.kcal,
      input.proteinG,
      input.carbsG,
      input.fatG,
    ),
  };
}

/**
 * Curated, strictly English in-RAM sample catalog used only when the visitor opts in
 * to public dataset lookups inside Demo Sandbox (zero external requests, ADR-0003).
 */
export const DEMO_PUBLIC_FOOD_CATALOG: readonly PublicFoodCandidate[] = [
  makeDemoPublicFood({
    provider: "open_food_facts",
    externalId: "3017620422003",
    name: "Hazelnut Cocoa Spread",
    brand: "Demo Pantry",
    referenceUnit: "g",
    defaultServingAmount: 15,
    defaultServingLabel: "1 tbsp (15 g)",
    kcal: 539,
    proteinG: 6.3,
    carbsG: 57.5,
    fatG: 30.9,
    incompleteMacros: false,
  }),
  makeDemoPublicFood({
    provider: "usda_fdc",
    externalId: "173944",
    name: "Bananas, Raw",
    brand: null,
    referenceUnit: "g",
    defaultServingAmount: 118,
    defaultServingLabel: "1 medium banana",
    kcal: 89,
    proteinG: 1.1,
    carbsG: 22.8,
    fatG: 0.3,
    incompleteMacros: false,
  }),
  makeDemoPublicFood({
    provider: "usda_fdc",
    externalId: "171477",
    name: "Chicken Breast, Cooked, Grilled",
    brand: null,
    referenceUnit: "g",
    defaultServingAmount: 140,
    defaultServingLabel: "1 grilled breast",
    kcal: 165,
    proteinG: 31,
    carbsG: 0,
    fatG: 3.6,
    incompleteMacros: false,
  }),
  makeDemoPublicFood({
    provider: "open_food_facts",
    externalId: "5411188110835",
    name: "Greek Yogurt, Plain 2%",
    brand: "Meadow Dairy",
    referenceUnit: "g",
    defaultServingAmount: 170,
    defaultServingLabel: "1 single cup",
    kcal: 73,
    proteinG: 10,
    carbsG: 3.6,
    fatG: 2,
    incompleteMacros: false,
  }),
  makeDemoPublicFood({
    provider: "open_food_facts",
    externalId: "7340131607536",
    name: "Unsweetened Oat Milk",
    brand: "Nordic Oats",
    referenceUnit: "ml",
    defaultServingAmount: 240,
    defaultServingLabel: "1 cup (240 ml)",
    kcal: 45,
    proteinG: 1,
    carbsG: 6.7,
    fatG: 1.5,
    incompleteMacros: false,
  }),
  makeDemoPublicFood({
    provider: "usda_fdc",
    externalId: "171265",
    name: "Whole Milk, 3.25% Fat",
    brand: null,
    referenceUnit: "ml",
    defaultServingAmount: 244,
    defaultServingLabel: "1 cup",
    kcal: 61,
    proteinG: 3.2,
    carbsG: 4.8,
    fatG: 3.3,
    incompleteMacros: false,
  }),
  makeDemoPublicFood({
    provider: "open_food_facts",
    externalId: "8000500310427",
    name: "Extra Virgin Olive Oil",
    brand: "Tuscan Press",
    referenceUnit: "ml",
    defaultServingAmount: 15,
    defaultServingLabel: "1 tbsp (15 ml)",
    kcal: 824,
    proteinG: 0,
    carbsG: 0,
    fatG: 91.6,
    incompleteMacros: false,
  }),
  makeDemoPublicFood({
    provider: "open_food_facts",
    externalId: "5010477348678",
    name: "Wildflower Raw Honey",
    brand: "Valley Apiaries",
    referenceUnit: "ml",
    defaultServingAmount: 21,
    defaultServingLabel: "1 tbsp",
    kcal: 430,
    proteinG: 0.4,
    carbsG: 116,
    fatG: 0,
    incompleteMacros: false,
  }),
  makeDemoPublicFood({
    provider: "open_food_facts",
    externalId: "4008400404127",
    name: "Rolled Oats, Whole Grain",
    brand: "Harvest Mill",
    referenceUnit: "g",
    defaultServingAmount: 50,
    defaultServingLabel: "1 bowl dry",
    kcal: 389,
    proteinG: 16.9,
    carbsG: 66.3,
    fatG: 6.9,
    incompleteMacros: false,
  }),
  makeDemoPublicFood({
    provider: "open_food_facts",
    externalId: "7613035974685",
    name: "High-Fiber Protein Bar",
    brand: "Trail Fuel",
    referenceUnit: "g",
    defaultServingAmount: 60,
    defaultServingLabel: "1 bar",
    // Intentionally diverges from 4-4-9 (expected 385 kcal vs 310 reported) to showcase warning.
    kcal: 310,
    proteinG: 32,
    carbsG: 38,
    fatG: 11.7,
    incompleteMacros: false,
  }),
  makeDemoPublicFood({
    provider: "open_food_facts",
    externalId: "8410076472519",
    name: "Ceremonial Matcha Powder",
    brand: "Kyoto Leaf",
    referenceUnit: "g",
    defaultServingAmount: 2,
    defaultServingLabel: "1 tsp",
    kcal: 324,
    proteinG: 29.6,
    carbsG: 38.5,
    fatG: 0,
    incompleteMacros: true,
  }),
  makeDemoPublicFood({
    provider: "usda_fdc",
    externalId: "175167",
    name: "Atlantic Salmon, Baked",
    brand: null,
    referenceUnit: "g",
    defaultServingAmount: 150,
    defaultServingLabel: "1 fillet",
    kcal: 206,
    proteinG: 22.1,
    carbsG: 0,
    fatG: 12.4,
    incompleteMacros: false,
  }),
];

function makeSavedFood(
  input: Omit<SavedFood, "normalizedName" | "createdAt" | "updatedAt">,
  timestamp: string,
): SavedFood {
  const canonicalTimestamp = canonicalizeIsoDateTime(timestamp);
  return {
    ...input,
    normalizedName: normalizeSavedFoodName(input.name),
    createdAt: canonicalTimestamp,
    updatedAt: canonicalTimestamp,
  };
}

function makeLinkedMeal(
  food: SavedFood,
  amount: number,
  meta: {
    id: string;
    clientRequestId: string;
    entryDate: string;
    loggedAt: string;
    mealSlot: MealEntry["mealSlot"];
    assumption: string;
    rawInput: string | null;
  },
): MealEntry {
  const scaled = scaleSavedFoodNutrition(food, amount);
  const canonicalLoggedAt = canonicalizeIsoDateTime(meta.loggedAt);
  return {
    id: meta.id,
    clientRequestId: meta.clientRequestId,
    entryDate: meta.entryDate,
    loggedAt: canonicalLoggedAt,
    mealSlot: meta.mealSlot,
    name: food.name,
    kcal: scaled.kcal,
    proteinG: scaled.proteinG,
    carbsG: scaled.carbsG,
    fatG: scaled.fatG,
    source: "saved_food",
    assumption: meta.assumption,
    rawInput: meta.rawInput,
    createdAt: canonicalLoggedAt,
    updatedAt: canonicalLoggedAt,
    savedFoodId: food.id,
    loggedAmount: scaled.loggedAmount,
    loggedUnit: food.referenceUnit,
  };
}

/**
 * Builds deterministic, strictly English Demo Sandbox fixtures anchored to DST-safe
 * relative calendar dates (today, today - 1, today - 2) in the Demo default time zone.
 * Every linked Saved Food meal derives its macros via scaleSavedFoodNutrition().
 */
export function createDemoSeedState(referenceDate: Date = new Date()): DemoSeedState {
  const today = getLocalDateString(referenceDate, DEMO_BASE_SETTINGS.timezone);
  const yesterday = shiftIsoDate(today, -1);
  const twoDaysAgo = shiftIsoDate(today, -2);
  const seedCreatedAt = canonicalizeIsoDateTime(`${twoDaysAgo}T07:00:00.000Z`);

  const settings: UserSettings = {
    ...DEMO_BASE_SETTINGS,
    updatedAt: seedCreatedAt,
  };

  const rolledOats = makeSavedFood(
    {
      id: "demo-food-oats",
      name: "Rolled Oats",
      referenceAmount: 100,
      referenceUnit: "g",
      defaultServingAmount: 50,
      defaultServingLabel: "1 bowl",
      kcal: 389,
      proteinG: 16.9,
      carbsG: 66.3,
      fatG: 6.9,
    },
    `${twoDaysAgo}T07:10:00.000Z`,
  );

  const chickenBreast = makeSavedFood(
    {
      id: "demo-food-chicken",
      name: "Grilled Chicken Breast",
      referenceAmount: 100,
      referenceUnit: "g",
      defaultServingAmount: null,
      defaultServingLabel: null,
      kcal: 165,
      proteinG: 31,
      carbsG: 0,
      fatG: 3.6,
    },
    `${twoDaysAgo}T07:15:00.000Z`,
  );

  const largeEgg = makeSavedFood(
    {
      id: "demo-food-egg",
      name: "Large Egg",
      referenceAmount: 100,
      referenceUnit: "g",
      defaultServingAmount: 55,
      defaultServingLabel: "1 large egg",
      kcal: 143,
      proteinG: 12.6,
      carbsG: 0.7,
      fatG: 9.5,
    },
    `${twoDaysAgo}T07:20:00.000Z`,
  );

  const almondMilk = makeSavedFood(
    {
      id: "demo-food-milk",
      name: "Unsweetened Almond Milk",
      referenceAmount: 100,
      referenceUnit: "ml",
      defaultServingAmount: 240,
      defaultServingLabel: "1 cup",
      kcal: 15,
      proteinG: 0.6,
      carbsG: 0.3,
      fatG: 1.2,
    },
    `${twoDaysAgo}T07:25:00.000Z`,
  );

  const wheyShake = makeSavedFood(
    {
      id: "demo-food-shake",
      name: "Whey Protein Shake",
      referenceAmount: 1,
      referenceUnit: "serving",
      defaultServingAmount: null,
      defaultServingLabel: "1 scoop + water",
      kcal: 120,
      proteinG: 24,
      carbsG: 3,
      fatG: 1.5,
    },
    `${twoDaysAgo}T07:30:00.000Z`,
  );

  const acaiBowl = makeSavedFood(
    {
      id: "demo-food-acai",
      name: "Açaí Berry Bowl",
      referenceAmount: 100,
      referenceUnit: "g",
      defaultServingAmount: 250,
      defaultServingLabel: "1 bowl",
      kcal: 112,
      proteinG: 2.2,
      carbsG: 16.5,
      fatG: 4.1,
    },
    `${twoDaysAgo}T07:35:00.000Z`,
  );

  const savedFoods: SavedFood[] = [
    rolledOats,
    chickenBreast,
    largeEgg,
    almondMilk,
    wheyShake,
    acaiBowl,
  ];

  const meals: MealEntry[] = [
    makeLinkedMeal(rolledOats, 50, {
      id: "demo-meal-today-1",
      clientRequestId: "demo-meal-req-today-1",
      entryDate: today,
      loggedAt: `${today}T08:15:00.000Z`,
      mealSlot: "breakfast",
      assumption: "1 × 1 bowl (50 g)",
      rawInput: "50g rolled oats",
    }),
    {
      id: "demo-meal-today-2",
      clientRequestId: "demo-meal-req-today-2",
      entryDate: today,
      loggedAt: `${today}T12:45:00.000Z`,
      mealSlot: "lunch",
      name: "Mediterranean Quinoa Bowl",
      kcal: 560,
      proteinG: 28,
      carbsG: 62,
      fatG: 21,
      source: "estimated",
      assumption: "180 g cooked quinoa, roasted chickpeas, feta, cucumber, and olive oil dressing.",
      rawInput: "mediterranean quinoa bowl with feta and chickpeas",
      createdAt: canonicalizeIsoDateTime(`${today}T12:45:00.000Z`),
      updatedAt: canonicalizeIsoDateTime(`${today}T12:45:00.000Z`),
      savedFoodId: null,
      loggedAmount: null,
      loggedUnit: null,
    },
    makeLinkedMeal(wheyShake, 1, {
      id: "demo-meal-today-3",
      clientRequestId: "demo-meal-req-today-3",
      entryDate: today,
      loggedAt: `${today}T16:10:00.000Z`,
      mealSlot: "snack",
      assumption: "1 × 1 scoop + water (1 serving)",
      rawInput: "1 serving whey protein shake",
    }),
    {
      // Intentionally exhibits a >15% 4-4-9 divergence (expected 231 kcal vs reported 200 kcal)
      // to showcase the non-blocking Macro Consistency Warning in Demo Sandbox.
      id: "demo-meal-today-4",
      clientRequestId: "demo-meal-req-today-4",
      entryDate: today,
      loggedAt: `${today}T19:05:00.000Z`,
      mealSlot: "snack",
      name: "Fiber Protein Bar",
      kcal: 200,
      proteinG: 20,
      carbsG: 22,
      fatG: 7,
      source: "user",
      assumption: "Nutrition label reports net energy with high soluble fiber content.",
      rawInput: null,
      createdAt: canonicalizeIsoDateTime(`${today}T19:05:00.000Z`),
      updatedAt: canonicalizeIsoDateTime(`${today}T19:05:00.000Z`),
      savedFoodId: null,
      loggedAmount: null,
      loggedUnit: null,
    },
    makeLinkedMeal(largeEgg, 110, {
      id: "demo-meal-yest-1",
      clientRequestId: "demo-meal-req-yest-1",
      entryDate: yesterday,
      loggedAt: `${yesterday}T08:00:00.000Z`,
      mealSlot: "breakfast",
      assumption: "2 × 1 large egg (110 g)",
      rawInput: "2 servings large egg",
    }),
    makeLinkedMeal(chickenBreast, 180, {
      id: "demo-meal-yest-2",
      clientRequestId: "demo-meal-req-yest-2",
      entryDate: yesterday,
      loggedAt: `${yesterday}T13:00:00.000Z`,
      mealSlot: "lunch",
      assumption: "180 g cooked grilled chicken breast.",
      rawInput: "180g grilled chicken breast",
    }),
    {
      id: "demo-meal-yest-3",
      clientRequestId: "demo-meal-req-yest-3",
      entryDate: yesterday,
      loggedAt: `${yesterday}T19:30:00.000Z`,
      mealSlot: "dinner",
      name: "Salmon, Roasted Potatoes & Greens",
      kcal: 640,
      proteinG: 42,
      carbsG: 48,
      fatG: 29,
      source: "estimated",
      assumption: "170 g baked salmon fillet, 200 g baby potatoes, mixed green vegetables.",
      rawInput: "baked salmon with roasted potatoes and greens",
      createdAt: canonicalizeIsoDateTime(`${yesterday}T19:30:00.000Z`),
      updatedAt: canonicalizeIsoDateTime(`${yesterday}T19:30:00.000Z`),
      savedFoodId: null,
      loggedAmount: null,
      loggedUnit: null,
    },
    makeLinkedMeal(almondMilk, 240, {
      id: "demo-meal-prev-1",
      clientRequestId: "demo-meal-req-prev-1",
      entryDate: twoDaysAgo,
      loggedAt: `${twoDaysAgo}T08:20:00.000Z`,
      mealSlot: "breakfast",
      assumption: "1 × 1 cup (240 ml)",
      rawInput: "240ml unsweetened almond milk",
    }),
    {
      id: "demo-meal-prev-2",
      clientRequestId: "demo-meal-req-prev-2",
      entryDate: twoDaysAgo,
      loggedAt: `${twoDaysAgo}T19:15:00.000Z`,
      mealSlot: "dinner",
      name: "Homemade Turkey Chili",
      kcal: 480,
      proteinG: 39,
      carbsG: 44,
      fatG: 15,
      source: "user",
      assumption: null,
      rawInput: null,
      createdAt: canonicalizeIsoDateTime(`${twoDaysAgo}T19:15:00.000Z`),
      updatedAt: canonicalizeIsoDateTime(`${twoDaysAgo}T19:15:00.000Z`),
      savedFoodId: null,
      loggedAmount: null,
      loggedUnit: null,
    },
  ];

  const hydration: HydrationEntry[] = [
    {
      id: "demo-hyd-today-1",
      clientRequestId: "demo-hyd-req-today-1",
      entryDate: today,
      loggedAt: canonicalizeIsoDateTime(`${today}T09:00:00.000Z`),
      amountMl: 500,
      source: "quick_add",
      createdAt: canonicalizeIsoDateTime(`${today}T09:00:00.000Z`),
      updatedAt: canonicalizeIsoDateTime(`${today}T09:00:00.000Z`),
    },
    {
      id: "demo-hyd-today-2",
      clientRequestId: "demo-hyd-req-today-2",
      entryDate: today,
      loggedAt: canonicalizeIsoDateTime(`${today}T14:30:00.000Z`),
      amountMl: 250,
      source: "quick_add",
      createdAt: canonicalizeIsoDateTime(`${today}T14:30:00.000Z`),
      updatedAt: canonicalizeIsoDateTime(`${today}T14:30:00.000Z`),
    },
    {
      id: "demo-hyd-yest-1",
      clientRequestId: "demo-hyd-req-yest-1",
      entryDate: yesterday,
      loggedAt: canonicalizeIsoDateTime(`${yesterday}T09:15:00.000Z`),
      amountMl: 500,
      source: "quick_add",
      createdAt: canonicalizeIsoDateTime(`${yesterday}T09:15:00.000Z`),
      updatedAt: canonicalizeIsoDateTime(`${yesterday}T09:15:00.000Z`),
    },
    {
      id: "demo-hyd-yest-2",
      clientRequestId: "demo-hyd-req-yest-2",
      entryDate: yesterday,
      loggedAt: canonicalizeIsoDateTime(`${yesterday}T13:30:00.000Z`),
      amountMl: 750,
      source: "manual",
      createdAt: canonicalizeIsoDateTime(`${yesterday}T13:30:00.000Z`),
      updatedAt: canonicalizeIsoDateTime(`${yesterday}T13:30:00.000Z`),
    },
    {
      id: "demo-hyd-yest-3",
      clientRequestId: "demo-hyd-req-yest-3",
      entryDate: yesterday,
      loggedAt: canonicalizeIsoDateTime(`${yesterday}T19:45:00.000Z`),
      amountMl: 300,
      source: "estimated",
      createdAt: canonicalizeIsoDateTime(`${yesterday}T19:45:00.000Z`),
      updatedAt: canonicalizeIsoDateTime(`${yesterday}T19:45:00.000Z`),
    },
    {
      id: "demo-hyd-prev-1",
      clientRequestId: "demo-hyd-req-prev-1",
      entryDate: twoDaysAgo,
      loggedAt: canonicalizeIsoDateTime(`${twoDaysAgo}T11:00:00.000Z`),
      amountMl: 1000,
      source: "manual",
      createdAt: canonicalizeIsoDateTime(`${twoDaysAgo}T11:00:00.000Z`),
      updatedAt: canonicalizeIsoDateTime(`${twoDaysAgo}T11:00:00.000Z`),
    },
    {
      id: "demo-hyd-prev-2",
      clientRequestId: "demo-hyd-req-prev-2",
      entryDate: twoDaysAgo,
      loggedAt: canonicalizeIsoDateTime(`${twoDaysAgo}T18:30:00.000Z`),
      amountMl: 500,
      source: "quick_add",
      createdAt: canonicalizeIsoDateTime(`${twoDaysAgo}T18:30:00.000Z`),
      updatedAt: canonicalizeIsoDateTime(`${twoDaysAgo}T18:30:00.000Z`),
    },
  ];

  return {
    settings,
    savedFoods,
    meals,
    hydration,
  };
}
