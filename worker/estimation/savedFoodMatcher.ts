import {
  MEAL_ASSUMPTION_MAX,
  MEAL_KCAL_MAX,
  MEAL_MACRO_MAX,
  type MealSlot,
} from "../../shared/diary.ts";
import type { EstimationItem, SavedFoodCandidate } from "../../shared/estimation.ts";
import {
  checkMacroCalorieConsistency,
  resolveServingMultiplierAmount,
  scaleSavedFoodNutrition,
} from "../../shared/nutrition.ts";
import {
  SAVED_FOOD_AMOUNT_MAX,
  normalizeSavedFoodName,
  type ReferenceUnit,
} from "../../shared/savedFoods.ts";

export interface ParsedSavedFoodQuery {
  readonly normalizedName: string;
  readonly explicitAmount: number | null;
  readonly explicitUnit: ReferenceUnit | null;
}

export type SavedFoodMatchResult =
  | { readonly kind: "match"; readonly item: EstimationItem }
  | { readonly kind: "overflow"; readonly message: string }
  | { readonly kind: "miss" };

const COMPOSITE_SEPARATOR_PATTERN = /[,;+&\n\r]|\s+(?:and|with|e|con)\s+/iu;
const PREFIX_QUANTITY_PATTERN =
  /^(\d+(?:\.\d+)?)\s*(grams?|gr|g|milliliters?|ml|servings?|srv)(?:\s+(?:of|di))?\s+(.+)$/iu;
const SUFFIX_QUANTITY_PATTERN =
  /^(.+?)\s+(\d+(?:\.\d+)?)\s*(grams?|gr|g|milliliters?|ml|servings?|srv)$/iu;
const LEADING_INVALID_QUANTITY_PATTERN =
  /^-\d|^\d+(?:\.\d+)?\s*(?:grams?|gr|g|milliliters?|ml|servings?|srv)\b/iu;

function canonicalizeUnit(rawUnit: string): ReferenceUnit | null {
  const lower = rawUnit.toLowerCase();
  if (lower === "g" || lower === "gr" || lower === "gram" || lower === "grams") {
    return "g";
  }
  if (lower === "ml" || lower === "milliliter" || lower === "milliliters") {
    return "ml";
  }
  if (lower === "serving" || lower === "servings" || lower === "srv") {
    return "serving";
  }
  return null;
}

/**
 * Parses a single-item meal description for exact normalized Saved Food matching.
 * Returns null for composite inputs (EN/IT separators) or invalid non-positive quantities.
 * Intentionally performs NO food-name plural stemming (Amendment #2).
 */
export function parseSavedFoodQuery(rawText: string): ParsedSavedFoodQuery | null {
  const trimmed = rawText.trim();
  if (!trimmed || COMPOSITE_SEPARATOR_PATTERN.test(trimmed)) {
    return null;
  }

  const prefixMatch = PREFIX_QUANTITY_PATTERN.exec(trimmed);
  if (prefixMatch) {
    const amount = Number(prefixMatch[1]);
    const unit = canonicalizeUnit(prefixMatch[2] ?? "");
    const normalizedName = normalizeSavedFoodName(prefixMatch[3] ?? "");
    if (!Number.isFinite(amount) || amount <= 0 || !unit || !normalizedName) {
      return null;
    }
    return { normalizedName, explicitAmount: amount, explicitUnit: unit };
  }

  const suffixMatch = SUFFIX_QUANTITY_PATTERN.exec(trimmed);
  if (suffixMatch) {
    const normalizedName = normalizeSavedFoodName(suffixMatch[1] ?? "");
    const amount = Number(suffixMatch[2]);
    const unit = canonicalizeUnit(suffixMatch[3] ?? "");
    if (!Number.isFinite(amount) || amount <= 0 || !unit || !normalizedName) {
      return null;
    }
    return { normalizedName, explicitAmount: amount, explicitUnit: unit };
  }

  if (LEADING_INVALID_QUANTITY_PATTERN.test(trimmed)) {
    return null;
  }

  const normalizedName = normalizeSavedFoodName(trimmed);
  if (!normalizedName) {
    return null;
  }

  return { normalizedName, explicitAmount: null, explicitUnit: null };
}

function truncateAssumption(value: string): string {
  return value.length <= MEAL_ASSUMPTION_MAX ? value : value.slice(0, MEAL_ASSUMPTION_MAX);
}

/**
 * Deterministically scales a matched Saved Food candidate for a parsed query.
 * Bare names resolve to 1 × defaultServingAmount when set, otherwise 1 × referenceAmount (D4-a).
 * Scaled overflows return kind="overflow" so callers respond with 400 rather than calling Gemini.
 */
export function matchSavedFoodCandidate(
  food: SavedFoodCandidate,
  query: ParsedSavedFoodQuery,
  defaultMealSlot: MealSlot | null,
): SavedFoodMatchResult {
  if (food.normalizedName !== query.normalizedName) {
    return { kind: "miss" };
  }

  let resolvedAmount: number;
  let assumption: string;

  if (query.explicitAmount === null || query.explicitUnit === null) {
    if (food.defaultServingAmount !== null) {
      resolvedAmount = resolveServingMultiplierAmount(1, food.defaultServingAmount);
      const label = food.defaultServingLabel ?? "serving";
      assumption = truncateAssumption(
        `Matched Saved Food "${food.name}": 1 × ${label} (${resolvedAmount} ${food.referenceUnit}).`,
      );
    } else {
      resolvedAmount = food.referenceAmount;
      assumption = truncateAssumption(
        `Matched Saved Food "${food.name}" (${resolvedAmount} ${food.referenceUnit}).`,
      );
    }
  } else if (query.explicitUnit === "serving" && food.defaultServingAmount !== null) {
    resolvedAmount = resolveServingMultiplierAmount(
      query.explicitAmount,
      food.defaultServingAmount,
    );
    const label = food.defaultServingLabel ?? "serving";
    assumption = truncateAssumption(
      `Matched Saved Food "${food.name}": ${query.explicitAmount} × ${label} (${resolvedAmount} ${food.referenceUnit}).`,
    );
  } else if (query.explicitUnit === food.referenceUnit) {
    resolvedAmount = query.explicitAmount;
    assumption = truncateAssumption(
      `Matched Saved Food "${food.name}" (${resolvedAmount} ${food.referenceUnit}).`,
    );
  } else {
    return { kind: "miss" };
  }

  if (!Number.isFinite(resolvedAmount) || resolvedAmount <= 0) {
    return {
      kind: "overflow",
      message: "Quantity is too small to log (rounds to 0).",
    };
  }
  if (resolvedAmount > SAVED_FOOD_AMOUNT_MAX) {
    return {
      kind: "overflow",
      message: `Logged amount must be at most ${SAVED_FOOD_AMOUNT_MAX}.`,
    };
  }

  const scaled = scaleSavedFoodNutrition(food, resolvedAmount);
  if (scaled.loggedAmount <= 0) {
    return {
      kind: "overflow",
      message: "Quantity is too small to log (rounds to 0).",
    };
  }
  if (scaled.loggedAmount > SAVED_FOOD_AMOUNT_MAX) {
    return {
      kind: "overflow",
      message: `Logged amount must be at most ${SAVED_FOOD_AMOUNT_MAX}.`,
    };
  }
  if (scaled.kcal > MEAL_KCAL_MAX) {
    return {
      kind: "overflow",
      message: `Scaled calories exceed the maximum of ${MEAL_KCAL_MAX} kcal.`,
    };
  }
  if (
    scaled.proteinG > MEAL_MACRO_MAX ||
    scaled.carbsG > MEAL_MACRO_MAX ||
    scaled.fatG > MEAL_MACRO_MAX
  ) {
    return {
      kind: "overflow",
      message: `Scaled macros exceed the maximum of ${MEAL_MACRO_MAX} g.`,
    };
  }

  return {
    kind: "match",
    item: {
      name: food.name,
      kcal: scaled.kcal,
      proteinG: scaled.proteinG,
      carbsG: scaled.carbsG,
      fatG: scaled.fatG,
      source: "saved_food",
      mealSlot: defaultMealSlot,
      confidence: "high",
      assumption,
      savedFoodId: food.id,
      loggedAmount: scaled.loggedAmount,
      loggedUnit: food.referenceUnit,
      macroConsistency: checkMacroCalorieConsistency(
        scaled.kcal,
        scaled.proteinG,
        scaled.carbsG,
        scaled.fatG,
      ),
    },
  };
}
