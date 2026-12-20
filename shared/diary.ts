import { z } from "zod";
import { isValidIsoDate } from "./nutrition.ts";
import { UserSettingsSchema } from "./settings.ts";

export const MEAL_SLOTS = ["breakfast", "lunch", "dinner", "snack"] as const;
export const MEAL_SOURCES = ["user", "estimated", "saved_food"] as const;

export const MEAL_NAME_MAX = 200;
export const MEAL_KCAL_MAX = 20000;
export const MEAL_MACRO_MAX = 2000;
export const MEAL_ASSUMPTION_MAX = 500;
export const MEAL_RAW_INPUT_MAX = 1000;
export const MEAL_ID_MAX = 128;
export const CLIENT_REQUEST_ID_MAX = 128;

export const MEAL_FIELDS = [
  "clientRequestId",
  "entryDate",
  "loggedAt",
  "mealSlot",
  "name",
  "kcal",
  "proteinG",
  "carbsG",
  "fatG",
  "source",
  "assumption",
  "rawInput",
] as const;

export type MealField = (typeof MEAL_FIELDS)[number];
export type MealFieldErrors = Partial<Record<MealField, string>>;

const MEAL_FIELD_SET: ReadonlySet<string> = new Set<string>(MEAL_FIELDS);

export const IsoDateSchema = z
  .string({ error: "Date must be in YYYY-MM-DD format." })
  .refine(isValidIsoDate, "Enter a valid calendar date in YYYY-MM-DD format.");

export const MealIdSchema = z
  .string({ error: "Meal ID is required." })
  .trim()
  .min(1, "Meal ID is required.")
  .max(MEAL_ID_MAX, `Meal ID must be at most ${MEAL_ID_MAX} characters.`)
  .refine((value) => !/\s/.test(value), "Meal ID cannot contain whitespace.");

export const MealSlotSchema = z.enum(MEAL_SLOTS, {
  error: "Meal slot must be breakfast, lunch, dinner, or snack.",
});
export type MealSlot = z.infer<typeof MealSlotSchema>;

export const MealSourceSchema = z.enum(MEAL_SOURCES, {
  error: "Meal source must be user, estimated, or saved_food.",
});
export type MealSource = z.infer<typeof MealSourceSchema>;

const mealNameSchema = z
  .string({ error: "Meal name is required." })
  .trim()
  .min(1, "Meal name is required.")
  .max(MEAL_NAME_MAX, `Meal name must be at most ${MEAL_NAME_MAX} characters.`);

const mealKcalSchema = z
  .number({ error: "Enter a whole number for calories." })
  .int("Calories must be a whole number.")
  .min(0, `Calories must be between 0 and ${MEAL_KCAL_MAX} kcal.`)
  .max(MEAL_KCAL_MAX, `Calories must be between 0 and ${MEAL_KCAL_MAX} kcal.`);

function macroGramsSchema(label: string) {
  return z
    .number({ error: `Enter a valid number for ${label}.` })
    .min(0, `${label} must be between 0 and ${MEAL_MACRO_MAX} g.`)
    .max(MEAL_MACRO_MAX, `${label} must be between 0 and ${MEAL_MACRO_MAX} g.`);
}

const optionalAssumptionSchema = z
  .string()
  .trim()
  .max(MEAL_ASSUMPTION_MAX, `Assumption must be at most ${MEAL_ASSUMPTION_MAX} characters.`)
  .nullable()
  .transform((value) => (value && value.length > 0 ? value : null));

const optionalRawInputSchema = z
  .string()
  .trim()
  .max(MEAL_RAW_INPUT_MAX, `Raw input must be at most ${MEAL_RAW_INPUT_MAX} characters.`)
  .nullable()
  .transform((value) => (value && value.length > 0 ? value : null));

export const MealEntrySchema = z.strictObject({
  id: MealIdSchema,
  clientRequestId: z.string().min(1).max(CLIENT_REQUEST_ID_MAX),
  entryDate: IsoDateSchema,
  loggedAt: z.iso.datetime(),
  mealSlot: MealSlotSchema.nullable(),
  name: z.string().min(1).max(MEAL_NAME_MAX),
  kcal: mealKcalSchema,
  proteinG: macroGramsSchema("Protein"),
  carbsG: macroGramsSchema("Carbs"),
  fatG: macroGramsSchema("Fat"),
  source: MealSourceSchema,
  assumption: z.string().max(MEAL_ASSUMPTION_MAX).nullable(),
  rawInput: z.string().max(MEAL_RAW_INPUT_MAX).nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type MealEntry = z.infer<typeof MealEntrySchema>;

export const CreateMealRequestSchema = z.strictObject({
  clientRequestId: z
    .string({ error: "Client request ID is required." })
    .trim()
    .min(1, "Client request ID is required.")
    .max(
      CLIENT_REQUEST_ID_MAX,
      `Client request ID must be at most ${CLIENT_REQUEST_ID_MAX} characters.`,
    ),
  entryDate: IsoDateSchema,
  loggedAt: z.iso
    .datetime({ error: "Logged timestamp must be an ISO-8601 UTC datetime." })
    .optional(),
  mealSlot: MealSlotSchema.nullable().optional().default(null),
  name: mealNameSchema,
  kcal: mealKcalSchema,
  proteinG: macroGramsSchema("Protein"),
  carbsG: macroGramsSchema("Carbs"),
  fatG: macroGramsSchema("Fat"),
  source: MealSourceSchema.optional().default("user"),
  assumption: optionalAssumptionSchema.optional().default(null),
  rawInput: optionalRawInputSchema.optional().default(null),
});
export type CreateMealRequest = z.input<typeof CreateMealRequestSchema>;
export type ParsedCreateMealRequest = z.output<typeof CreateMealRequestSchema>;

export const UpdateMealRequestSchema = z
  .strictObject({
    entryDate: IsoDateSchema.optional(),
    loggedAt: z.iso
      .datetime({ error: "Logged timestamp must be an ISO-8601 UTC datetime." })
      .optional(),
    mealSlot: MealSlotSchema.nullable().optional(),
    name: mealNameSchema.optional(),
    kcal: mealKcalSchema.optional(),
    proteinG: macroGramsSchema("Protein").optional(),
    carbsG: macroGramsSchema("Carbs").optional(),
    fatG: macroGramsSchema("Fat").optional(),
    assumption: optionalAssumptionSchema.optional(),
  })
  .refine((data) => Object.values(data).some((value) => value !== undefined), {
    message: "Provide at least one field to update.",
  });
export type UpdateMealRequest = z.input<typeof UpdateMealRequestSchema>;
export type ParsedUpdateMealRequest = z.output<typeof UpdateMealRequestSchema>;

export const DailySummarySchema = z.strictObject({
  entryDate: IsoDateSchema,
  totalKcal: z.number().int().min(0),
  totalProteinG: z.number().min(0),
  totalCarbsG: z.number().min(0),
  totalFatG: z.number().min(0),
  totalWaterMl: z.number().int().min(0),
  kcalTarget: z.number().int().min(1),
  proteinTargetG: z.number().min(0),
  carbsTargetG: z.number().min(0),
  fatTargetG: z.number().min(0),
  waterTargetMl: z.number().int().min(0),
});
export type DailySummary = z.infer<typeof DailySummarySchema>;

export const DailySnapshotSchema = z.strictObject({
  date: IsoDateSchema,
  meals: z.array(MealEntrySchema),
  // [TECHNICAL DEBT] Empty placeholder until Issue #5 introduces HydrationEntrySchema.
  hydration: z.array(z.never()),
  settings: UserSettingsSchema,
  summary: DailySummarySchema,
});
export type DailySnapshot = z.infer<typeof DailySnapshotSchema>;

export const DeleteMealResponseSchema = z.strictObject({
  ok: z.literal(true),
  id: MealIdSchema,
});

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function normalizeNullableText(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function canonicalizeIsoDateTime(value: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

/**
 * Normalizes signed zero (-0), empty optional strings, and ISO UTC timestamps
 * on parsed meal creation payloads.
 */
export function normalizeCreateMealPayload(
  input: ParsedCreateMealRequest,
): ParsedCreateMealRequest {
  return {
    ...input,
    ...(input.loggedAt !== undefined ? { loggedAt: canonicalizeIsoDateTime(input.loggedAt) } : {}),
    name: input.name.trim(),
    kcal: normalizeZero(input.kcal),
    proteinG: normalizeZero(input.proteinG),
    carbsG: normalizeZero(input.carbsG),
    fatG: normalizeZero(input.fatG),
    assumption: normalizeNullableText(input.assumption),
    rawInput: normalizeNullableText(input.rawInput),
  };
}

/**
 * Normalizes signed zero (-0), empty optional strings, and ISO UTC timestamps
 * on parsed meal update payloads.
 */
export function normalizeUpdateMealPayload(
  input: ParsedUpdateMealRequest,
): ParsedUpdateMealRequest {
  const normalized: ParsedUpdateMealRequest = {};
  if (input.entryDate !== undefined) normalized.entryDate = input.entryDate;
  if (input.loggedAt !== undefined) {
    normalized.loggedAt = canonicalizeIsoDateTime(input.loggedAt);
  }
  if (input.mealSlot !== undefined) normalized.mealSlot = input.mealSlot;
  if (input.name !== undefined) normalized.name = input.name.trim();
  if (input.kcal !== undefined) normalized.kcal = normalizeZero(input.kcal);
  if (input.proteinG !== undefined) normalized.proteinG = normalizeZero(input.proteinG);
  if (input.carbsG !== undefined) normalized.carbsG = normalizeZero(input.carbsG);
  if (input.fatG !== undefined) normalized.fatG = normalizeZero(input.fatG);
  if (input.assumption !== undefined) {
    normalized.assumption = normalizeNullableText(input.assumption);
  }
  return normalized;
}

/**
 * Converts a ZodError from meal schemas into a 400 payload with optional per-field errors.
 */
export function extractMealFieldErrors(error: z.ZodError): {
  error: string;
  fieldErrors?: MealFieldErrors;
} {
  const fieldErrors: MealFieldErrors = {};
  let hasFieldError = false;

  for (const issue of error.issues) {
    const key = issue.path[0];
    if (typeof key === "string" && MEAL_FIELD_SET.has(key)) {
      const field = key as MealField;
      if (!fieldErrors[field]) {
        fieldErrors[field] = issue.message;
        hasFieldError = true;
      }
    }
  }

  const summary = error.issues[0]?.message ?? "Invalid meal payload.";
  return hasFieldError ? { error: summary, fieldErrors } : { error: summary };
}

/**
 * Deterministic comparator matching SQL ORDER BY logged_at ASC, created_at ASC, id ASC.
 */
export function compareMealEntries(
  a: Pick<MealEntry, "loggedAt" | "createdAt" | "id">,
  b: Pick<MealEntry, "loggedAt" | "createdAt" | "id">,
): number {
  if (a.loggedAt !== b.loggedAt) {
    return a.loggedAt < b.loggedAt ? -1 : 1;
  }
  if (a.createdAt !== b.createdAt) {
    return a.createdAt < b.createdAt ? -1 : 1;
  }
  if (a.id !== b.id) {
    return a.id < b.id ? -1 : 1;
  }
  return 0;
}
