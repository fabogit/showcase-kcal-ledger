import type { MealSlot } from "./diary.ts";
import type { UserSettings } from "./settings.ts";

export const MACRO_CONSISTENCY_MIN_KCAL = 50;
export const MACRO_CONSISTENCY_THRESHOLD = 0.15;

export interface MealMacrosLike {
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
}

export interface HydrationAmountLike {
  amountMl: number;
}

export interface MacroConsistencyResult {
  expectedKcal: number;
  deltaKcal: number;
  discrepancyRatio: number;
  hasWarning: boolean;
}

export interface DailySummaryTotals {
  entryDate: string;
  totalKcal: number;
  totalProteinG: number;
  totalCarbsG: number;
  totalFatG: number;
  totalWaterMl: number;
  kcalTarget: number;
  proteinTargetG: number;
  carbsTargetG: number;
  fatTargetG: number;
  waterTargetMl: number;
}

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Rounds a gram macro value to 0.1 g without IEEE-754 decimal drift, NaN on
 * scientific-notation inputs (e.g. 1e-7 or 1e21), or signed zero (-0).
 */
export function roundMacroG(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  if (Math.abs(value) >= 1e20) {
    return Math.round(value);
  }
  const rounded = Math.round(Number(`${value.toFixed(6)}e1`)) / 10;
  return rounded === 0 ? 0 : rounded;
}

/**
 * Computes deterministic Daily Summary totals from Meal Entries, Hydration Entries,
 * and Owner Daily Targets, rounding macro sums once at the aggregate level.
 */
export function computeDailySummary(
  entryDate: string,
  meals: readonly MealMacrosLike[],
  hydration: readonly HydrationAmountLike[],
  targets: UserSettings,
): DailySummaryTotals {
  let totalKcal = 0;
  let totalProteinG = 0;
  let totalCarbsG = 0;
  let totalFatG = 0;
  let totalWaterMl = 0;

  for (const meal of meals) {
    totalKcal += Math.round(meal.kcal);
    totalProteinG += meal.proteinG;
    totalCarbsG += meal.carbsG;
    totalFatG += meal.fatG;
  }

  for (const entry of hydration) {
    totalWaterMl += Math.round(entry.amountMl);
  }

  return {
    entryDate,
    totalKcal: totalKcal === 0 ? 0 : totalKcal,
    totalProteinG: roundMacroG(totalProteinG),
    totalCarbsG: roundMacroG(totalCarbsG),
    totalFatG: roundMacroG(totalFatG),
    totalWaterMl: totalWaterMl === 0 ? 0 : totalWaterMl,
    kcalTarget: targets.dailyKcalTarget,
    proteinTargetG: targets.dailyProteinTargetG,
    carbsTargetG: targets.dailyCarbsTargetG,
    fatTargetG: targets.dailyFatTargetG,
    waterTargetMl: targets.dailyWaterTargetMl,
  };
}

/**
 * Evaluates whether reported kcal diverges by more than 15% from the exact 4-4-9
 * macronutrient formula when kcal >= 50. Always non-blocking.
 */
export function checkMacroCalorieConsistency(
  kcal: number,
  proteinG: number,
  carbsG: number,
  fatG: number,
): MacroConsistencyResult {
  const exactExpectedKcal = proteinG * 4 + carbsG * 4 + fatG * 9;
  const absDelta = Math.abs(kcal - exactExpectedKcal);
  const discrepancyRatio = kcal < MACRO_CONSISTENCY_MIN_KCAL ? 0 : absDelta / kcal;

  return {
    expectedKcal: Math.round(exactExpectedKcal),
    deltaKcal: Math.round(absDelta),
    discrepancyRatio,
    hasWarning:
      kcal >= MACRO_CONSISTENCY_MIN_KCAL && discrepancyRatio > MACRO_CONSISTENCY_THRESHOLD,
  };
}

/**
 * Validates a strict calendar date in YYYY-MM-DD format, rejecting impossible
 * dates such as 2026-02-31, 2026-02-29, or 1900-02-29.
 */
export function isValidIsoDate(value: string): boolean {
  const match = ISO_DATE_PATTERN.exec(value);
  if (!match) {
    return false;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }

  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/**
 * Shifts a YYYY-MM-DD calendar date by deltaDays using pure UTC arithmetic so
 * DST transitions never skip or repeat a Diary Day.
 */
export function shiftIsoDate(isoDate: string, deltaDays: number): string {
  if (!isValidIsoDate(isoDate)) {
    throw new RangeError(`Invalid ISO date: ${isoDate}`);
  }
  const [year, month, day] = isoDate.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const y = String(shifted.getUTCFullYear()).padStart(4, "0");
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

type FormatterVariant = "date" | "hour" | "time";

const FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

function getCachedFormatter(
  timeZone: string,
  variant: FormatterVariant,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = `${timeZone}:${variant}`;
  const cached = FORMATTER_CACHE.get(key);
  if (cached) {
    return cached;
  }

  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", { ...options, timeZone });
  } catch (error) {
    if (error instanceof RangeError && timeZone !== "UTC") {
      return getCachedFormatter("UTC", variant, options);
    }
    throw error;
  }

  FORMATTER_CACHE.set(key, formatter);
  return formatter;
}

function extractPart(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string {
  return parts.find((part) => part.type === type)?.value ?? "";
}

/**
 * Formats a Date as YYYY-MM-DD in the given IANA time zone (defaulting to UTC).
 * Falls back safely to UTC if the runtime rejects an unknown time zone.
 */
export function getLocalDateString(date: Date, timeZone = "UTC"): string {
  const formatter = getCachedFormatter(timeZone, "date", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(date);
  const year = extractPart(parts, "year");
  const month = extractPart(parts, "month");
  const day = extractPart(parts, "day");
  return `${year}-${month}-${day}`;
}

/**
 * Selects the smart default Meal Slot from local 24-hour time (h23):
 * 05:00-10:59 breakfast, 11:00-14:59 lunch, 15:00-17:59 snack,
 * 18:00-21:59 dinner, 22:00-04:59 snack.
 */
export function getDefaultMealSlotForTime(date: Date, timeZone = "UTC"): MealSlot {
  const formatter = getCachedFormatter(timeZone, "hour", {
    hour: "2-digit",
    hourCycle: "h23",
  });
  const rawHour = Number(extractPart(formatter.formatToParts(date), "hour"));
  const hour = Number.isFinite(rawHour) ? rawHour % 24 : 0;

  if (hour >= 5 && hour <= 10) {
    return "breakfast";
  }
  if (hour >= 11 && hour <= 14) {
    return "lunch";
  }
  if (hour >= 18 && hour <= 21) {
    return "dinner";
  }
  return "snack";
}

/**
 * Formats an ISO-8601 UTC timestamp as local HH:mm in the given IANA time zone.
 */
export function formatLocalTime(isoTimestamp: string, timeZone = "UTC"): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const formatter = getCachedFormatter(timeZone, "time", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(date);
  const rawHour = Number(extractPart(parts, "hour"));
  const hour = String(Number.isFinite(rawHour) ? rawHour % 24 : 0).padStart(2, "0");
  const minute = extractPart(parts, "minute").padStart(2, "0");
  return `${hour}:${minute}`;
}

export interface SavedFoodNutritionLike extends MealMacrosLike {
  referenceAmount: number;
}

export interface ScaledNutritionResult {
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  scaleFactor: number;
  loggedAmount: number;
}

/**
 * Rounds a positive portion amount to 0.001 precision without IEEE-754 decimal drift,
 * scientific-notation NaN bugs, or signed zero (-0).
 */
export function roundAmount(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  if (Math.abs(value) >= 1e20) {
    return Math.round(value);
  }
  const rounded = Math.round(Number(`${value.toFixed(6)}e3`)) / 1000;
  return rounded === 0 ? 0 : rounded;
}

/**
 * Deterministically scales a Saved Food's reference nutrition to loggedAmount
 * using value * (loggedAmount / referenceAmount).
 */
export function scaleSavedFoodNutrition(
  food: SavedFoodNutritionLike,
  loggedAmount: number,
): ScaledNutritionResult {
  if (
    !Number.isFinite(food.referenceAmount) ||
    food.referenceAmount <= 0 ||
    !Number.isFinite(loggedAmount) ||
    loggedAmount <= 0
  ) {
    throw new RangeError("Reference amount and logged amount must be positive finite numbers.");
  }
  if (
    !Number.isFinite(food.kcal) ||
    !Number.isFinite(food.proteinG) ||
    !Number.isFinite(food.carbsG) ||
    !Number.isFinite(food.fatG)
  ) {
    throw new RangeError("Nutrition values must be finite numbers.");
  }

  const scaleFactor = loggedAmount / food.referenceAmount;
  const kcal = Math.round(food.kcal * scaleFactor);
  return {
    kcal: kcal === 0 ? 0 : kcal,
    proteinG: roundMacroG(food.proteinG * scaleFactor),
    carbsG: roundMacroG(food.carbsG * scaleFactor),
    fatG: roundMacroG(food.fatG * scaleFactor),
    scaleFactor,
    loggedAmount: roundAmount(loggedAmount),
  };
}

/**
 * Resolves a default serving multiplier into an exact amount in the Saved Food's referenceUnit.
 */
export function resolveServingMultiplierAmount(
  servingCount: number,
  defaultServingAmount: number,
): number {
  if (
    !Number.isFinite(servingCount) ||
    servingCount <= 0 ||
    !Number.isFinite(defaultServingAmount) ||
    defaultServingAmount <= 0
  ) {
    throw new RangeError(
      "Serving count and default serving amount must be positive finite numbers.",
    );
  }
  return roundAmount(servingCount * defaultServingAmount);
}
