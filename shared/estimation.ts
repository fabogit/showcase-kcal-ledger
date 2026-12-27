import { z } from "zod";
import {
  MEAL_ASSUMPTION_MAX,
  MEAL_KCAL_MAX,
  MEAL_MACRO_MAX,
  MEAL_NAME_MAX,
  MEAL_RAW_INPUT_MAX,
  MealSlotSchema,
  type MealSlot,
} from "./diary.ts";
import { HYDRATION_AMOUNT_MAX_ML } from "./hydration.ts";
import { IsoDateSchema } from "./primitives.ts";
import {
  REFERENCE_UNITS,
  ReferenceUnitSchema,
  SAVED_FOOD_AMOUNT_MAX,
  SavedFoodIdSchema,
  createPositiveAmountSchema,
  type ReferenceUnit,
} from "./savedFoods.ts";
import { EstimationModeSchema, type EstimationMode } from "./settings.ts";

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
export const GEMINI_INTERACTIONS_ENDPOINT =
  "https://generativelanguage.googleapis.com/v1/interactions";
export const GEMINI_API_REVISION_HEADER = "2026-05-20";
export const ESTIMATION_MAX_ITEMS = 20;
export const ESTIMATION_MAX_CANDIDATES = 30;
export const ESTIMATION_TIMEOUT_MS = 15_000;

export const ESTIMATION_CONFIDENCE_LEVELS = ["high", "medium", "low"] as const;
export const ESTIMATION_ITEM_SOURCES = ["estimated", "saved_food"] as const;
export const ESTIMATION_ERROR_CODES = [
  "missing_api_key",
  "invalid_api_key",
  "rate_limited",
  "upstream_unavailable",
  "timeout",
  "invalid_output",
] as const;

export const EstimationConfidenceSchema = z.enum(ESTIMATION_CONFIDENCE_LEVELS);
export type EstimationConfidence = z.infer<typeof EstimationConfidenceSchema>;

export const EstimationItemSourceSchema = z.enum(ESTIMATION_ITEM_SOURCES);
export type EstimationItemSource = z.infer<typeof EstimationItemSourceSchema>;

export const EstimationErrorCodeSchema = z.enum(ESTIMATION_ERROR_CODES);
export type EstimationErrorCode = z.infer<typeof EstimationErrorCodeSchema>;

const GEMINI_MODEL_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const REFERENCE_UNIT_SET: ReadonlySet<string> = new Set<string>(REFERENCE_UNITS);

/**
 * Validates and trims an optional GEMINI_MODEL binding, falling back to DEFAULT_GEMINI_MODEL.
 */
export function normalizeGeminiModel(rawModel: string | undefined): string {
  const trimmed = rawModel?.trim() ?? "";
  if (!trimmed || !GEMINI_MODEL_PATTERN.test(trimmed)) {
    return DEFAULT_GEMINI_MODEL;
  }
  return trimmed;
}

export const MacroConsistencyResultSchema = z.strictObject({
  expectedKcal: z.number().int().min(0),
  deltaKcal: z.number().int().min(0),
  discrepancyRatio: z.number().min(0),
  hasWarning: z.boolean(),
});

export const EstimateMealRequestSchema = z.strictObject({
  text: z
    .string({ error: "Describe what you ate or drank." })
    .trim()
    .min(1, "Describe what you ate or drank.")
    .max(MEAL_RAW_INPUT_MAX, `Description must be at most ${MEAL_RAW_INPUT_MAX} characters.`),
  mode: EstimationModeSchema,
  entryDate: IsoDateSchema.optional(),
});
export type EstimateMealRequest = z.input<typeof EstimateMealRequestSchema>;
export type ParsedEstimateMealRequest = z.output<typeof EstimateMealRequestSchema>;

const positiveLoggedAmountSchema = createPositiveAmountSchema("Logged amount");

export const EstimationItemSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(MEAL_NAME_MAX),
    kcal: z.number().int().min(0).max(MEAL_KCAL_MAX),
    proteinG: z.number().refine(Number.isFinite).min(0).max(MEAL_MACRO_MAX),
    carbsG: z.number().refine(Number.isFinite).min(0).max(MEAL_MACRO_MAX),
    fatG: z.number().refine(Number.isFinite).min(0).max(MEAL_MACRO_MAX),
    source: EstimationItemSourceSchema,
    mealSlot: MealSlotSchema.nullable(),
    confidence: EstimationConfidenceSchema,
    assumption: z.string().max(MEAL_ASSUMPTION_MAX).nullable(),
    savedFoodId: SavedFoodIdSchema.nullable(),
    loggedAmount: positiveLoggedAmountSchema.nullable(),
    loggedUnit: ReferenceUnitSchema.nullable(),
    macroConsistency: MacroConsistencyResultSchema,
  })
  .superRefine((data, ctx) => {
    if ((data.loggedAmount === null) !== (data.loggedUnit === null)) {
      ctx.addIssue({
        code: "custom",
        path: [data.loggedAmount === null ? "loggedAmount" : "loggedUnit"],
        message: "Logged amount and logged unit must both be set or both be null.",
      });
    }
    if (data.savedFoodId !== null && data.source !== "saved_food") {
      ctx.addIssue({
        code: "custom",
        path: ["savedFoodId"],
        message: "Saved food ID can only be set when source is saved_food.",
      });
    }
    if (data.source === "saved_food" && data.savedFoodId === null) {
      ctx.addIssue({
        code: "custom",
        path: ["savedFoodId"],
        message: "Saved food source requires a savedFoodId.",
      });
    }
  });
export type EstimationItem = z.infer<typeof EstimationItemSchema>;

export const EstimationResponseSchema = z.strictObject({
  items: z.array(EstimationItemSchema).max(ESTIMATION_MAX_ITEMS),
  waterMl: z.number().int().min(0).max(HYDRATION_AMOUNT_MAX_ML),
  providerId: z.string().min(1).max(64),
  inferredMealSlot: MealSlotSchema.nullable(),
  rawInput: z.string().trim().min(1).max(MEAL_RAW_INPUT_MAX),
  fallbackSuggested: z.boolean(),
});
export type EstimationResponse = z.infer<typeof EstimationResponseSchema>;

/**
 * Flat LLM-facing schema sent to Gemini Structured Output via Zod v4 z.toJSONSchema().
 * Every property is required and nullable where optional to keep constrained decoding lean;
 * strict numeric/length bounds are enforced during post-LLM Zod validation.
 */
const GeminiDraftItemSchema = z.object({
  name: z.string().describe("Concise meal item name, 1-200 chars."),
  kcal: z.number().int().describe("Estimated whole-number calories (0-20000)."),
  proteinG: z.number().describe("Protein in grams (0-2000)."),
  carbsG: z.number().describe("Carbohydrates in grams (0-2000)."),
  fatG: z.number().describe("Fat in grams (0-2000)."),
  mealSlot: MealSlotSchema.nullable().describe("Inferred meal slot or null."),
  confidence: EstimationConfidenceSchema.describe("Estimation confidence level."),
  assumption: z
    .string()
    .nullable()
    .describe("Brief portion or preparation assumption (max 500 chars) or null."),
  savedFoodId: z
    .string()
    .nullable()
    .describe("Exact id from saved_foods_candidates if clearly matched, else null."),
  loggedAmount: z
    .number()
    .nullable()
    .describe("Positive quantity in the item's unit if known, else null."),
  loggedUnit: ReferenceUnitSchema.nullable().describe(
    "Unit ('g', 'ml', or 'serving') matching loggedAmount, else null.",
  ),
});

export const GeminiEstimationPayloadSchema = z.object({
  items: z
    .array(GeminiDraftItemSchema)
    .max(ESTIMATION_MAX_ITEMS)
    .describe("Extracted food items; empty if only hydration or nothing recognizable."),
  waterMl: z
    .number()
    .int()
    .min(0)
    .max(HYDRATION_AMOUNT_MAX_ML)
    .describe("Standalone fluid/water intake in ml (0-10000), else 0."),
  inferredMealSlot: MealSlotSchema.nullable().describe("Overall inferred meal slot or null."),
});
export type GeminiEstimationPayload = z.infer<typeof GeminiEstimationPayloadSchema>;

/**
 * Generates the JSON Schema for Gemini Interactions API response_format.schema
 * using native Zod v4 z.toJSONSchema(), stripping top-level $schema metadata.
 */
export function buildGeminiEstimationJsonSchema(): Record<string, unknown> {
  const generated = z.toJSONSchema(GeminiEstimationPayloadSchema) as Record<string, unknown>;
  const { $schema: _ignored, ...cleanSchema } = generated;
  return cleanSchema;
}

/**
 * Coerces an estimated (unlinked) item's (loggedAmount, loggedUnit) pair to (null, null)
 * unless both values are valid positive finite amounts (<= 100000) and canonical units.
 */
export function sanitizeEstimatedItemPortion(
  loggedAmount: number | null,
  loggedUnit: string | null,
): { loggedAmount: number | null; loggedUnit: ReferenceUnit | null } {
  if (
    typeof loggedAmount === "number" &&
    Number.isFinite(loggedAmount) &&
    loggedAmount > 0 &&
    loggedAmount <= SAVED_FOOD_AMOUNT_MAX &&
    typeof loggedUnit === "string" &&
    REFERENCE_UNIT_SET.has(loggedUnit)
  ) {
    return {
      loggedAmount,
      loggedUnit: loggedUnit as ReferenceUnit,
    };
  }
  return { loggedAmount: null, loggedUnit: null };
}

/**
 * Extracts text from the last consecutive run of trailing model_output steps
 * returned by the raw Gemini Interactions API REST response.
 */
export function extractInteractionOutputText(payload: unknown): string | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }
  const record = payload as { status?: unknown; steps?: unknown };
  if (record.status !== "completed" || !Array.isArray(record.steps)) {
    return null;
  }

  const trailingTexts: string[] = [];
  let sawTrailingModelOutput = false;
  for (let i = record.steps.length - 1; i >= 0; i -= 1) {
    const step = record.steps[i] as { type?: unknown; content?: unknown } | null;
    if (!step || typeof step !== "object" || step.type !== "model_output") {
      if (sawTrailingModelOutput) {
        break;
      }
      continue;
    }
    sawTrailingModelOutput = true;
    if (!Array.isArray(step.content)) {
      continue;
    }
    const stepTexts: string[] = [];
    for (const part of step.content) {
      if (
        part &&
        typeof part === "object" &&
        (part as { type?: unknown }).type === "text" &&
        typeof (part as { text?: unknown }).text === "string"
      ) {
        stepTexts.push((part as { text: string }).text);
      }
    }
    if (stepTexts.length > 0) {
      trailingTexts.unshift(stepTexts.join(""));
    }
  }

  const combined = trailingTexts.join("").trim();
  return combined.length > 0 ? combined : null;
}

export interface SavedFoodCandidate {
  readonly id: string;
  readonly name: string;
  readonly normalizedName: string;
  readonly referenceAmount: number;
  readonly referenceUnit: ReferenceUnit;
  readonly defaultServingAmount: number | null;
  readonly defaultServingLabel: string | null;
  readonly kcal: number;
  readonly proteinG: number;
  readonly carbsG: number;
  readonly fatG: number;
}

export interface EstimationRequest {
  readonly text: string;
  readonly mode: EstimationMode;
  readonly savedFoods: readonly SavedFoodCandidate[];
  readonly defaultMealSlot?: MealSlot;
}

export interface EstimationContext {
  readonly signal?: AbortSignal;
}

export interface EstimationProvider {
  readonly id: string;
  estimate(request: EstimationRequest, context?: EstimationContext): Promise<EstimationResponse>;
}

export class EstimationProviderError extends Error {
  readonly code: EstimationErrorCode;
  readonly retryAfterSeconds?: number;
  readonly upstreamStatus?: number;

  constructor(
    code: EstimationErrorCode,
    message: string,
    retryAfterSeconds?: number,
    upstreamStatus?: number,
  ) {
    super(message);
    this.name = "EstimationProviderError";
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    this.upstreamStatus = upstreamStatus;
  }
}

export interface EstimationProviderRegistry {
  get(id: string): EstimationProvider | undefined;
  has(id: string): boolean;
  ids(): readonly string[];
}

/**
 * Creates a lightweight immutable registry of EstimationProvider strategies so future
 * connectors (Open Food Facts, USDA, Demo BYOK Gemini) plug in without rewriting callers.
 */
export function createEstimationProviderRegistry(
  providers: readonly EstimationProvider[],
): EstimationProviderRegistry {
  const map = new Map<string, EstimationProvider>();
  for (const provider of providers) {
    map.set(provider.id, provider);
  }
  return {
    get: (id) => map.get(id),
    has: (id) => map.has(id),
    ids: () => Array.from(map.keys()),
  };
}
