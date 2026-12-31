import { z } from "zod";
import { MEAL_ASSUMPTION_MAX } from "./diary.ts";
import { MacroConsistencyResultSchema } from "./estimation.ts";
import { checkMacroCalorieConsistency, roundAmount, roundMacroG } from "./nutrition.ts";
import {
  SAVED_FOOD_AMOUNT_MAX,
  SAVED_FOOD_NAME_MAX,
  SAVED_FOOD_SERVING_LABEL_MAX,
  normalizeSavedFoodName,
} from "./savedFoods.ts";

export const PUBLIC_DATASET_PROVIDER_IDS = ["open_food_facts", "usda_fdc"] as const;
export const PUBLIC_DATASET_PROVIDER_FILTERS = ["all", "open_food_facts", "usda_fdc"] as const;
export const PUBLIC_FOOD_REFERENCE_UNITS = ["g", "ml"] as const;
export const PUBLIC_DATASET_ERROR_CODES = [
  "public_datasets_disabled",
  "provider_not_configured",
  "rate_limited",
  "upstream_unavailable",
  "timeout",
  "invalid_output",
] as const;

export const PUBLIC_DATASET_QUERY_MAX = 100;
export const PUBLIC_DATASET_LIMIT_DEFAULT = 8;
export const PUBLIC_DATASET_LIMIT_MAX = 15;
export const PUBLIC_DATASET_MERGED_LIMIT_MAX = 20;
export const PUBLIC_DATASET_BRAND_MAX = 120;
export const PUBLIC_DATASET_EXTERNAL_ID_MAX = 64;
export const PUBLIC_DATASET_USER_AGENT_MAX = 200;
export const PUBLIC_DATASET_DEFAULT_USER_AGENT =
  "KcalLedger/1.0 (https://github.com/fabogit/showcase-kcal-ledger)";
export const PUBLIC_DATASET_PROVIDER_ID = "public_dataset";

export const KJ_TO_KCAL_DIVISOR = 4.184;

export const PUBLIC_FOOD_SANITY_LIMITS = {
  g: { maxKcalPer100: 1050, maxMacroGPer100: 105 },
  ml: { maxKcalPer100: 1250, maxMacroGPer100: 150 },
} as const;

export const PUBLIC_DATASETS_DISABLED_MESSAGE =
  "Public nutrition dataset lookups are disabled. Enable them in Settings to search.";

export const PublicDatasetProviderIdSchema = z.enum(PUBLIC_DATASET_PROVIDER_IDS);
export type PublicDatasetProviderId = z.infer<typeof PublicDatasetProviderIdSchema>;

export const PublicDatasetProviderFilterSchema = z.enum(PUBLIC_DATASET_PROVIDER_FILTERS);
export type PublicDatasetProviderFilter = z.infer<typeof PublicDatasetProviderFilterSchema>;

export const PublicFoodReferenceUnitSchema = z.enum(PUBLIC_FOOD_REFERENCE_UNITS);
export type PublicFoodReferenceUnit = z.infer<typeof PublicFoodReferenceUnitSchema>;

export const PublicDatasetErrorCodeSchema = z.enum(PUBLIC_DATASET_ERROR_CODES);
export type PublicDatasetErrorCode = z.infer<typeof PublicDatasetErrorCodeSchema>;

export const PublicDatasetWarningCodeSchema = z.enum([
  "rate_limited",
  "upstream_unavailable",
  "timeout",
  "invalid_output",
]);
export type PublicDatasetWarningCode = z.infer<typeof PublicDatasetWarningCodeSchema>;

export const PublicDatasetSearchRequestSchema = z.strictObject({
  q: z
    .string({ error: "Enter a food name or barcode to search." })
    .trim()
    .min(1, "Enter a food name or barcode to search.")
    .max(
      PUBLIC_DATASET_QUERY_MAX,
      `Search query must be at most ${PUBLIC_DATASET_QUERY_MAX} characters.`,
    ),
  limit: z
    .number({ error: "Limit must be a whole number." })
    .int("Limit must be a whole number.")
    .min(1, "Limit must be at least 1.")
    .max(PUBLIC_DATASET_LIMIT_MAX, `Limit must be at most ${PUBLIC_DATASET_LIMIT_MAX}.`)
    .optional(),
  provider: PublicDatasetProviderFilterSchema.optional(),
});
export type PublicDatasetSearchRequest = z.input<typeof PublicDatasetSearchRequestSchema>;
export type ParsedPublicDatasetSearchRequest = z.output<typeof PublicDatasetSearchRequestSchema>;

export const PublicFoodCandidateSchema = z
  .strictObject({
    provider: PublicDatasetProviderIdSchema,
    externalId: z.string().trim().min(1).max(PUBLIC_DATASET_EXTERNAL_ID_MAX),
    name: z.string().trim().min(1).max(SAVED_FOOD_NAME_MAX),
    brand: z.string().trim().min(1).max(PUBLIC_DATASET_BRAND_MAX).nullable(),
    referenceAmount: z.literal(100),
    referenceUnit: PublicFoodReferenceUnitSchema,
    defaultServingAmount: z
      .number()
      .refine(Number.isFinite)
      .gt(0)
      .max(SAVED_FOOD_AMOUNT_MAX)
      .nullable(),
    defaultServingLabel: z.string().trim().min(1).max(SAVED_FOOD_SERVING_LABEL_MAX).nullable(),
    kcal: z.number().int().min(0).max(PUBLIC_FOOD_SANITY_LIMITS.ml.maxKcalPer100),
    proteinG: z
      .number()
      .refine(Number.isFinite)
      .min(0)
      .max(PUBLIC_FOOD_SANITY_LIMITS.ml.maxMacroGPer100),
    carbsG: z
      .number()
      .refine(Number.isFinite)
      .min(0)
      .max(PUBLIC_FOOD_SANITY_LIMITS.ml.maxMacroGPer100),
    fatG: z
      .number()
      .refine(Number.isFinite)
      .min(0)
      .max(PUBLIC_FOOD_SANITY_LIMITS.ml.maxMacroGPer100),
    incompleteMacros: z.boolean(),
    macroConsistency: MacroConsistencyResultSchema,
  })
  .superRefine((data, ctx) => {
    const limits = PUBLIC_FOOD_SANITY_LIMITS[data.referenceUnit];
    if (data.kcal > limits.maxKcalPer100) {
      ctx.addIssue({
        code: "custom",
        path: ["kcal"],
        message: `Calories per 100 ${data.referenceUnit} exceed sanity cap.`,
      });
    }
    if (
      data.proteinG > limits.maxMacroGPer100 ||
      data.carbsG > limits.maxMacroGPer100 ||
      data.fatG > limits.maxMacroGPer100
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["proteinG"],
        message: `Macronutrients per 100 ${data.referenceUnit} exceed sanity cap.`,
      });
    }
    if (data.defaultServingLabel !== null && data.defaultServingAmount === null) {
      ctx.addIssue({
        code: "custom",
        path: ["defaultServingAmount"],
        message: "Default serving amount is required when a serving label is set.",
      });
    }
  });
export type PublicFoodCandidate = z.infer<typeof PublicFoodCandidateSchema>;

export const PublicDatasetWarningSchema = z.strictObject({
  provider: PublicDatasetProviderIdSchema,
  code: PublicDatasetWarningCodeSchema,
  message: z.string().min(1).max(300),
  retryAfterSeconds: z.number().int().min(0).max(3600).optional(),
});
export type PublicDatasetWarning = z.infer<typeof PublicDatasetWarningSchema>;

export const PublicDatasetSearchResponseSchema = z.strictObject({
  query: z.string().trim().min(1).max(PUBLIC_DATASET_QUERY_MAX),
  items: z.array(PublicFoodCandidateSchema).max(PUBLIC_DATASET_MERGED_LIMIT_MAX),
  sourcesQueried: z.array(PublicDatasetProviderIdSchema),
  warnings: z.array(PublicDatasetWarningSchema),
});
export type PublicDatasetSearchResponse = z.infer<typeof PublicDatasetSearchResponseSchema>;

export class PublicDatasetAdapterError extends Error {
  readonly code: PublicDatasetWarningCode | "provider_not_configured";
  readonly provider: PublicDatasetProviderId;
  readonly retryAfterSeconds?: number;
  readonly upstreamStatus?: number;

  constructor(
    provider: PublicDatasetProviderId,
    code: PublicDatasetWarningCode | "provider_not_configured",
    message: string,
    retryAfterSeconds?: number,
    upstreamStatus?: number,
  ) {
    super(message);
    this.name = "PublicDatasetAdapterError";
    this.provider = provider;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    this.upstreamStatus = upstreamStatus;
  }
}

/**
 * Maps a PublicDatasetAdapterError to the canonical HTTP status code for API responses.
 */
export function mapPublicDatasetErrorStatus(
  error: PublicDatasetAdapterError,
): 429 | 502 | 503 | 504 {
  switch (error.code) {
    case "provider_not_configured":
      return 503;
    case "rate_limited":
      return 429;
    case "timeout":
      return 504;
    case "invalid_output":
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
  }
}

const PRINTABLE_ASCII_PATTERN = /^[\x20-\x7E]+$/;
const STRICT_DECIMAL_STRING_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const BARCODE_QUERY_PATTERN = /^\d{8,14}$/;
const ML_QUANTITY_HINT_PATTERN = /(?:^|[\s\d])(ml|cl|l|milliliters?|liters?|litres?)\b/i;

/**
 * Returns true when a trimmed query looks like a standard EAN/UPC/GTIN barcode (8..14 digits).
 */
export function isBarcodeQuery(query: string): boolean {
  return BARCODE_QUERY_PATTERN.test(query.trim());
}

/**
 * Sanitizes an optional OPEN_FOOD_FACTS_USER_AGENT header value to printable ASCII only
 * (no CRLF injection, max 200 chars), falling back to the static Kcal Ledger User-Agent.
 */
export function sanitizeOpenFoodFactsUserAgent(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (
    !trimmed ||
    trimmed.length > PUBLIC_DATASET_USER_AGENT_MAX ||
    !PRINTABLE_ASCII_PATTERN.test(trimmed)
  ) {
    return PUBLIC_DATASET_DEFAULT_USER_AGENT;
  }
  return trimmed;
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * Parses an upstream numeric value strictly (finite number or plain decimal string).
 * Returns null for missing, empty, boolean, non-numeric, NaN, or Infinity inputs.
 */
export function parseStrictFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? normalizeZero(value) : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed || !STRICT_DECIMAL_STRING_PATTERN.test(trimmed)) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? normalizeZero(parsed) : null;
  }
  return null;
}

function parseNonNegativeMacro(value: unknown): { value: number | null; invalid: boolean } {
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
    return { value: null, invalid: false };
  }
  const parsed = parseStrictFiniteNumber(value);
  if (parsed === null || parsed < 0) {
    return { value: null, invalid: true };
  }
  return { value: roundMacroG(parsed), invalid: false };
}

function cleanBoundedText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const collapsed = value.trim().replace(/\s+/gu, " ");
  if (!collapsed) {
    return null;
  }
  return collapsed.length <= maxLength ? collapsed : collapsed.slice(0, maxLength).trim();
}

function extractOffBrand(rawBrands: unknown): string | null {
  if (typeof rawBrands === "string") {
    return cleanBoundedText(rawBrands, PUBLIC_DATASET_BRAND_MAX);
  }
  if (Array.isArray(rawBrands)) {
    const parts: string[] = [];
    for (const entry of rawBrands) {
      if (typeof entry === "string") {
        const cleaned = entry.trim();
        if (cleaned) {
          parts.push(cleaned);
        }
      }
    }
    if (parts.length > 0) {
      return cleanBoundedText(parts.join(", "), PUBLIC_DATASET_BRAND_MAX);
    }
  }
  return null;
}

function hasAny100gNutriment(nutriments: Record<string, unknown>): boolean {
  const keys = [
    "energy-kcal_100g",
    "energy-kj_100g",
    "energy_100g",
    "proteins_100g",
    "carbohydrates_100g",
    "fat_100g",
  ];
  return keys.some((key) => parseStrictFiniteNumber(nutriments[key]) !== null);
}

function resolveOffReferenceUnit(
  product: Record<string, unknown>,
  nutriments: Record<string, unknown>,
): PublicFoodReferenceUnit | null {
  const rawBasis =
    typeof product.nutrition_data_per === "string"
      ? product.nutrition_data_per.trim().toLowerCase().replace(/\s+/g, "")
      : "";

  if (rawBasis === "100ml") {
    return "ml";
  }
  if (rawBasis === "100g") {
    return "g";
  }
  if (rawBasis === "serving") {
    return hasAny100gNutriment(nutriments) ? "g" : null;
  }

  // Fallback to product_quantity_unit / quantity ONLY when nutrition_data_per is absent.
  const qtyUnit =
    typeof product.product_quantity_unit === "string"
      ? product.product_quantity_unit.trim().toLowerCase()
      : "";
  if (qtyUnit === "ml" || qtyUnit === "cl" || qtyUnit === "l") {
    return "ml";
  }
  if (qtyUnit === "g" || qtyUnit === "kg") {
    return "g";
  }

  const rawQuantity = typeof product.quantity === "string" ? product.quantity.trim() : "";
  if (rawQuantity && ML_QUANTITY_HINT_PATTERN.test(rawQuantity)) {
    return "ml";
  }

  return "g";
}

function extractOffEnergyKcal(nutriments: Record<string, unknown>): number | null {
  const explicitKcal = parseStrictFiniteNumber(nutriments["energy-kcal_100g"]);
  if (explicitKcal !== null) {
    return explicitKcal < 0 ? null : normalizeZero(Math.round(explicitKcal));
  }

  const explicitKj = parseStrictFiniteNumber(nutriments["energy-kj_100g"]);
  if (explicitKj !== null) {
    return explicitKj < 0 ? null : normalizeZero(Math.round(explicitKj / KJ_TO_KCAL_DIVISOR));
  }

  const genericEnergy = parseStrictFiniteNumber(nutriments["energy_100g"]);
  if (genericEnergy !== null) {
    if (genericEnergy < 0) {
      return null;
    }
    const rawUnit =
      typeof nutriments["energy_unit"] === "string"
        ? nutriments["energy_unit"].trim().toLowerCase()
        : "";
    if (rawUnit === "kcal") {
      return normalizeZero(Math.round(genericEnergy));
    }
    if (!rawUnit || rawUnit === "kj") {
      return normalizeZero(Math.round(genericEnergy / KJ_TO_KCAL_DIVISOR));
    }
  }

  return null;
}

function extractOffDefaultServing(
  product: Record<string, unknown>,
  referenceUnit: PublicFoodReferenceUnit,
): { defaultServingAmount: number | null; defaultServingLabel: string | null } {
  const parsedAmount = parseStrictFiniteNumber(product.serving_quantity);
  if (parsedAmount === null || parsedAmount <= 0 || parsedAmount > SAVED_FOOD_AMOUNT_MAX) {
    return { defaultServingAmount: null, defaultServingLabel: null };
  }

  const rawLabel = cleanBoundedText(product.serving_size, SAVED_FOOD_SERVING_LABEL_MAX);
  if (rawLabel) {
    const labelLower = rawLabel.toLowerCase();
    const mentionsMl = /\bml\b/.test(labelLower);
    const mentionsG = /\bg\b/.test(labelLower);
    // Avoid attaching a serving amount whose stated unit conflicts with the reference unit.
    if (
      (referenceUnit === "g" && mentionsMl && !mentionsG) ||
      (referenceUnit === "ml" && mentionsG && !mentionsMl)
    ) {
      return { defaultServingAmount: null, defaultServingLabel: null };
    }
  }

  return {
    defaultServingAmount: roundAmount(parsedAmount),
    defaultServingLabel: rawLabel,
  };
}

function passesSanityLimits(
  unit: PublicFoodReferenceUnit,
  kcal: number,
  proteinG: number,
  carbsG: number,
  fatG: number,
): boolean {
  const limits = PUBLIC_FOOD_SANITY_LIMITS[unit];
  return (
    kcal >= 0 &&
    kcal <= limits.maxKcalPer100 &&
    proteinG >= 0 &&
    proteinG <= limits.maxMacroGPer100 &&
    carbsG >= 0 &&
    carbsG <= limits.maxMacroGPer100 &&
    fatG >= 0 &&
    fatG <= limits.maxMacroGPer100
  );
}

/**
 * Normalizes a single raw Open Food Facts product record into a validated PublicFoodCandidate
 * anchored to 100 g or 100 ml, or returns null when incomplete, negative, or out of sanity bounds.
 */
export function normalizeOpenFoodFactsProduct(rawProduct: unknown): PublicFoodCandidate | null {
  if (!rawProduct || typeof rawProduct !== "object" || Array.isArray(rawProduct)) {
    return null;
  }
  const product = rawProduct as Record<string, unknown>;

  const externalId = cleanBoundedText(
    typeof product.code === "number" ? String(product.code) : product.code,
    PUBLIC_DATASET_EXTERNAL_ID_MAX,
  );
  const name = cleanBoundedText(product.product_name, SAVED_FOOD_NAME_MAX);
  if (!externalId || !name || normalizeSavedFoodName(name).length === 0) {
    return null;
  }

  const rawNutriments = product.nutriments;
  if (!rawNutriments || typeof rawNutriments !== "object" || Array.isArray(rawNutriments)) {
    return null;
  }
  const nutriments = rawNutriments as Record<string, unknown>;

  const referenceUnit = resolveOffReferenceUnit(product, nutriments);
  if (!referenceUnit) {
    return null;
  }

  const kcal = extractOffEnergyKcal(nutriments);
  if (kcal === null) {
    return null;
  }

  const protein = parseNonNegativeMacro(nutriments["proteins_100g"]);
  const carbs = parseNonNegativeMacro(nutriments["carbohydrates_100g"]);
  const fat = parseNonNegativeMacro(nutriments["fat_100g"]);
  if (protein.invalid || carbs.invalid || fat.invalid) {
    return null;
  }

  const proteinG = protein.value ?? 0;
  const carbsG = carbs.value ?? 0;
  const fatG = fat.value ?? 0;
  const incompleteMacros = protein.value === null || carbs.value === null || fat.value === null;

  if (!passesSanityLimits(referenceUnit, kcal, proteinG, carbsG, fatG)) {
    return null;
  }

  const brand = extractOffBrand(product.brands);
  const serving = extractOffDefaultServing(product, referenceUnit);

  const candidate = {
    provider: "open_food_facts" as const,
    externalId,
    name,
    brand,
    referenceAmount: 100 as const,
    referenceUnit,
    defaultServingAmount: serving.defaultServingAmount,
    defaultServingLabel: serving.defaultServingLabel,
    kcal,
    proteinG,
    carbsG,
    fatG,
    incompleteMacros,
    macroConsistency: checkMacroCalorieConsistency(kcal, proteinG, carbsG, fatG),
  };

  const validated = PublicFoodCandidateSchema.safeParse(candidate);
  return validated.success ? validated.data : null;
}

const USDA_ENERGY_KCAL_IDS = [1008, 2047, 2048] as const;
const USDA_ENERGY_KJ_ID = 1062;
const USDA_PROTEIN_ID = 1003;
const USDA_CARBS_ID = 1005;
const USDA_FAT_ID = 1004;

interface UsdaNutrientEntry {
  nutrientId: number;
  unitName: string;
  value: number;
}

function parseUsdaNutrientList(rawNutrients: unknown): UsdaNutrientEntry[] | null {
  if (!Array.isArray(rawNutrients)) {
    return null;
  }
  const entries: UsdaNutrientEntry[] = [];
  for (const item of rawNutrients) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const record = item as Record<string, unknown>;
    const nutrientId = parseStrictFiniteNumber(record.nutrientId);
    const value = parseStrictFiniteNumber(record.value);
    if (nutrientId === null || !Number.isInteger(nutrientId) || value === null) {
      continue;
    }
    const unitName =
      typeof record.unitName === "string" ? record.unitName.trim().toUpperCase() : "";
    entries.push({ nutrientId, unitName, value });
  }
  return entries;
}

function extractUsdaEnergyKcal(entries: readonly UsdaNutrientEntry[]): {
  value: number | null;
  invalid: boolean;
} {
  for (const targetId of USDA_ENERGY_KCAL_IDS) {
    const match = entries.find((entry) => entry.nutrientId === targetId);
    if (!match) {
      continue;
    }
    if (match.unitName && match.unitName !== "KCAL") {
      continue;
    }
    if (match.value < 0) {
      return { value: null, invalid: true };
    }
    return { value: normalizeZero(Math.round(match.value)), invalid: false };
  }

  const kjMatch = entries.find((entry) => entry.nutrientId === USDA_ENERGY_KJ_ID);
  if (kjMatch && (!kjMatch.unitName || kjMatch.unitName === "KJ")) {
    if (kjMatch.value < 0) {
      return { value: null, invalid: true };
    }
    return {
      value: normalizeZero(Math.round(kjMatch.value / KJ_TO_KCAL_DIVISOR)),
      invalid: false,
    };
  }

  return { value: null, invalid: false };
}

function extractUsdaMacro(
  entries: readonly UsdaNutrientEntry[],
  nutrientId: number,
): { value: number | null; invalid: boolean } {
  const match = entries.find((entry) => entry.nutrientId === nutrientId);
  if (!match) {
    return { value: null, invalid: false };
  }
  if (match.unitName && match.unitName !== "G") {
    return { value: null, invalid: false };
  }
  if (match.value < 0) {
    return { value: null, invalid: true };
  }
  return { value: roundMacroG(match.value), invalid: false };
}

/**
 * Normalizes a single raw USDA FoodData Central food item into a validated PublicFoodCandidate
 * anchored to 100 g or 100 ml, or returns null when incomplete, negative, or out of sanity bounds.
 */
export function normalizeUsdaFood(rawFood: unknown): PublicFoodCandidate | null {
  if (!rawFood || typeof rawFood !== "object" || Array.isArray(rawFood)) {
    return null;
  }
  const food = rawFood as Record<string, unknown>;

  const fdcId = parseStrictFiniteNumber(food.fdcId);
  if (fdcId === null || !Number.isInteger(fdcId) || fdcId <= 0) {
    return null;
  }

  const name = cleanBoundedText(food.description, SAVED_FOOD_NAME_MAX);
  if (!name || normalizeSavedFoodName(name).length === 0) {
    return null;
  }

  const nutrients = parseUsdaNutrientList(food.foodNutrients);
  if (!nutrients) {
    return null;
  }

  const energy = extractUsdaEnergyKcal(nutrients);
  if (energy.invalid || energy.value === null) {
    return null;
  }

  const protein = extractUsdaMacro(nutrients, USDA_PROTEIN_ID);
  const carbs = extractUsdaMacro(nutrients, USDA_CARBS_ID);
  const fat = extractUsdaMacro(nutrients, USDA_FAT_ID);
  if (protein.invalid || carbs.invalid || fat.invalid) {
    return null;
  }

  const rawServingUnit =
    typeof food.servingSizeUnit === "string" ? food.servingSizeUnit.trim().toLowerCase() : "";
  const referenceUnit: PublicFoodReferenceUnit =
    rawServingUnit === "ml" || rawServingUnit === "mlt" ? "ml" : "g";

  const proteinG = protein.value ?? 0;
  const carbsG = carbs.value ?? 0;
  const fatG = fat.value ?? 0;
  const incompleteMacros = protein.value === null || carbs.value === null || fat.value === null;

  if (!passesSanityLimits(referenceUnit, energy.value, proteinG, carbsG, fatG)) {
    return null;
  }

  const brand =
    cleanBoundedText(food.brandName, PUBLIC_DATASET_BRAND_MAX) ??
    cleanBoundedText(food.brandOwner, PUBLIC_DATASET_BRAND_MAX);

  let defaultServingAmount: number | null = null;
  let defaultServingLabel: string | null = null;
  const rawServingSize = parseStrictFiniteNumber(food.servingSize);
  const servingUnitMatches =
    (referenceUnit === "ml" && (rawServingUnit === "ml" || rawServingUnit === "mlt")) ||
    (referenceUnit === "g" && (rawServingUnit === "g" || rawServingUnit === "grm"));
  if (
    servingUnitMatches &&
    rawServingSize !== null &&
    rawServingSize > 0 &&
    rawServingSize <= SAVED_FOOD_AMOUNT_MAX
  ) {
    defaultServingAmount = roundAmount(rawServingSize);
    defaultServingLabel = cleanBoundedText(
      food.householdServingFullText,
      SAVED_FOOD_SERVING_LABEL_MAX,
    );
  }

  const candidate = {
    provider: "usda_fdc" as const,
    externalId: String(fdcId),
    name,
    brand,
    referenceAmount: 100 as const,
    referenceUnit,
    defaultServingAmount,
    defaultServingLabel,
    kcal: energy.value,
    proteinG,
    carbsG,
    fatG,
    incompleteMacros,
    macroConsistency: checkMacroCalorieConsistency(energy.value, proteinG, carbsG, fatG),
  };

  const validated = PublicFoodCandidateSchema.safeParse(candidate);
  return validated.success ? validated.data : null;
}

/**
 * Returns the short display label for a public nutrition dataset provider.
 */
export function getPublicDatasetProviderLabel(provider: PublicDatasetProviderId): string {
  return provider === "open_food_facts" ? "Open Food Facts" : "USDA FoodData Central";
}

/**
 * Formats a concise provenance assumption string for a Diary Meal Entry derived from a public food,
 * guaranteed to fit within MEAL_ASSUMPTION_MAX (500 characters).
 */
export function buildPublicFoodProvenance(
  candidate: Pick<PublicFoodCandidate, "provider" | "externalId" | "referenceUnit">,
  scaledAmount: number,
): string {
  const sourceLabel = getPublicDatasetProviderLabel(candidate.provider);
  const roundedAmount = roundAmount(scaledAmount);
  const baseText =
    roundedAmount === 100
      ? `${sourceLabel} #${candidate.externalId} (100 ${candidate.referenceUnit} reference)`
      : `${sourceLabel} #${candidate.externalId} (scaled from 100 ${candidate.referenceUnit} to ${roundedAmount} ${candidate.referenceUnit})`;
  return baseText.length <= MEAL_ASSUMPTION_MAX ? baseText : baseText.slice(0, MEAL_ASSUMPTION_MAX);
}
