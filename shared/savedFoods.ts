import { z } from "zod";
import { ENTRY_ID_MAX, createEntryIdSchema } from "./primitives.ts";

export const REFERENCE_UNITS = ["g", "ml", "serving"] as const;

export const SAVED_FOOD_NAME_MAX = 200;
export const SAVED_FOOD_AMOUNT_MAX = 100000;
export const SAVED_FOOD_SERVING_LABEL_MAX = 120;
export const SAVED_FOOD_SEARCH_MAX = 200;
export const SAVED_FOOD_KCAL_MAX = 20000;
export const SAVED_FOOD_MACRO_MAX = 2000;
export const SAVED_FOOD_ID_MAX = ENTRY_ID_MAX;

export const DEFAULT_SERVING_AMOUNT_REQUIRED_ERROR =
  "Default serving amount is required when a serving label is set for g or ml foods.";
export const SAVED_FOOD_DUPLICATE_NAME_ERROR = "A Saved Food with this name already exists.";

export const SAVED_FOOD_FIELDS = [
  "name",
  "referenceAmount",
  "referenceUnit",
  "defaultServingAmount",
  "defaultServingLabel",
  "kcal",
  "proteinG",
  "carbsG",
  "fatG",
] as const;

export type SavedFoodField = (typeof SAVED_FOOD_FIELDS)[number];
export type SavedFoodFieldErrors = Partial<Record<SavedFoodField, string>>;

const SAVED_FOOD_FIELD_SET: ReadonlySet<string> = new Set<string>(SAVED_FOOD_FIELDS);

export const SavedFoodIdSchema = createEntryIdSchema("Saved food");

export const ReferenceUnitSchema = z.enum(REFERENCE_UNITS, {
  error: "Reference unit must be g, ml, or serving.",
});
export type ReferenceUnit = z.infer<typeof ReferenceUnitSchema>;

/**
 * Canonicalizes a Saved Food name or search query via NFKD + nonspacing mark removal (\p{Mn})
 * + NFKC + whitespace collapse + lowercase, preserving ASCII punctuation (^, `, ').
 */
export function normalizeSavedFoodName(rawName: string): string {
  return rawName
    .normalize("NFKD")
    .replace(/\p{Mn}/gu, "")
    .normalize("NFKC")
    .trim()
    .replace(/\s+/gu, " ")
    .toLowerCase();
}

/**
 * Builds a finite positive amount schema (> 0 and <= 100000).
 */
export function createPositiveAmountSchema(label: string) {
  return z
    .number({ error: `Enter a valid number for ${label}.` })
    .refine(Number.isFinite, `Enter a valid number for ${label}.`)
    .gt(0, `${label} must be greater than 0.`)
    .max(SAVED_FOOD_AMOUNT_MAX, `${label} must be at most ${SAVED_FOOD_AMOUNT_MAX}.`);
}

const savedFoodNameSchema = z
  .string({ error: "Food name is required." })
  .trim()
  .min(1, "Food name is required.")
  .max(SAVED_FOOD_NAME_MAX, `Food name must be at most ${SAVED_FOOD_NAME_MAX} characters.`)
  .superRefine((value, ctx) => {
    const normalized = normalizeSavedFoodName(value);
    if (normalized.length < 1) {
      ctx.addIssue({
        code: "custom",
        message: "Food name is required.",
      });
    } else if (normalized.length > SAVED_FOOD_NAME_MAX) {
      ctx.addIssue({
        code: "custom",
        message: `Normalized food name must be at most ${SAVED_FOOD_NAME_MAX} characters.`,
      });
    }
  });

const savedFoodKcalSchema = z
  .number({ error: "Enter a whole number for calories." })
  .int("Calories must be a whole number.")
  .min(0, `Calories must be between 0 and ${SAVED_FOOD_KCAL_MAX} kcal.`)
  .max(SAVED_FOOD_KCAL_MAX, `Calories must be between 0 and ${SAVED_FOOD_KCAL_MAX} kcal.`);

function savedFoodMacroSchema(label: string) {
  return z
    .number({ error: `Enter a valid number for ${label}.` })
    .refine(Number.isFinite, `Enter a valid number for ${label}.`)
    .min(0, `${label} must be between 0 and ${SAVED_FOOD_MACRO_MAX} g.`)
    .max(SAVED_FOOD_MACRO_MAX, `${label} must be between 0 and ${SAVED_FOOD_MACRO_MAX} g.`);
}

const optionalServingLabelSchema = z
  .string()
  .trim()
  .max(
    SAVED_FOOD_SERVING_LABEL_MAX,
    `Default serving label must be at most ${SAVED_FOOD_SERVING_LABEL_MAX} characters.`,
  )
  .nullable()
  .transform((value) => (value && value.length > 0 ? value : null));

const defaultServingAmountSchema = createPositiveAmountSchema("Default serving amount").nullable();

function validatePersistedDefaultServing(
  data: {
    referenceUnit: ReferenceUnit;
    defaultServingAmount: number | null;
    defaultServingLabel: string | null;
  },
  ctx: z.RefinementCtx,
): void {
  if (
    data.referenceUnit !== "serving" &&
    data.defaultServingLabel !== null &&
    data.defaultServingAmount === null
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["defaultServingAmount"],
      message: DEFAULT_SERVING_AMOUNT_REQUIRED_ERROR,
    });
  }
}

const SavedFoodObjectSchema = z.strictObject({
  id: SavedFoodIdSchema,
  name: z.string().trim().min(1).max(SAVED_FOOD_NAME_MAX),
  normalizedName: z.string().min(1).max(SAVED_FOOD_NAME_MAX),
  referenceAmount: createPositiveAmountSchema("Reference amount"),
  referenceUnit: ReferenceUnitSchema,
  defaultServingAmount: defaultServingAmountSchema,
  defaultServingLabel: z.string().trim().min(1).max(SAVED_FOOD_SERVING_LABEL_MAX).nullable(),
  kcal: savedFoodKcalSchema,
  proteinG: savedFoodMacroSchema("Protein"),
  carbsG: savedFoodMacroSchema("Carbs"),
  fatG: savedFoodMacroSchema("Fat"),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const SavedFoodSchema = SavedFoodObjectSchema.superRefine(validatePersistedDefaultServing);
export type SavedFood = z.infer<typeof SavedFoodSchema>;

export const SavedFoodListItemSchema = SavedFoodObjectSchema.extend({
  usageCount: z.number().int().min(0),
  lastUsedAt: z.iso.datetime().nullable(),
}).superRefine(validatePersistedDefaultServing);
export type SavedFoodListItem = z.infer<typeof SavedFoodListItemSchema>;

export const SavedFoodListResponseSchema = z.strictObject({
  items: z.array(SavedFoodListItemSchema),
});
export type SavedFoodListResponse = z.infer<typeof SavedFoodListResponseSchema>;

export const CreateSavedFoodRequestSchema = z
  .strictObject({
    name: savedFoodNameSchema,
    referenceAmount: createPositiveAmountSchema("Reference amount"),
    referenceUnit: ReferenceUnitSchema,
    defaultServingAmount: defaultServingAmountSchema.optional().default(null),
    defaultServingLabel: optionalServingLabelSchema.optional().default(null),
    kcal: savedFoodKcalSchema,
    proteinG: savedFoodMacroSchema("Protein"),
    carbsG: savedFoodMacroSchema("Carbs"),
    fatG: savedFoodMacroSchema("Fat"),
  })
  .superRefine(validatePersistedDefaultServing);
export type CreateSavedFoodRequest = z.input<typeof CreateSavedFoodRequestSchema>;
export type ParsedCreateSavedFoodRequest = z.output<typeof CreateSavedFoodRequestSchema>;

// Strictly NO .default(null) on UpdateSavedFoodRequestSchema fields so omitted fields stay
// undefined during partial PATCH updates (preventing silent clearing of existing values).
export const UpdateSavedFoodRequestSchema = z
  .strictObject({
    name: savedFoodNameSchema.optional(),
    referenceAmount: createPositiveAmountSchema("Reference amount").optional(),
    referenceUnit: ReferenceUnitSchema.optional(),
    defaultServingAmount: defaultServingAmountSchema.optional(),
    defaultServingLabel: optionalServingLabelSchema.optional(),
    kcal: savedFoodKcalSchema.optional(),
    proteinG: savedFoodMacroSchema("Protein").optional(),
    carbsG: savedFoodMacroSchema("Carbs").optional(),
    fatG: savedFoodMacroSchema("Fat").optional(),
  })
  .refine((data) => Object.values(data).some((value) => value !== undefined), {
    message: "Provide at least one field to update.",
  })
  .superRefine((data, ctx) => {
    // Only reject at Zod layer when referenceUnit is explicitly 'g' or 'ml'; omitted
    // referenceUnit edits on existing rows are enforced atomically by the SQLite CHECK.
    if (
      (data.referenceUnit === "g" || data.referenceUnit === "ml") &&
      data.defaultServingLabel !== null &&
      data.defaultServingLabel !== undefined &&
      data.defaultServingAmount === null
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["defaultServingAmount"],
        message: DEFAULT_SERVING_AMOUNT_REQUIRED_ERROR,
      });
    }
  });
export type UpdateSavedFoodRequest = z.input<typeof UpdateSavedFoodRequestSchema>;
export type ParsedUpdateSavedFoodRequest = z.output<typeof UpdateSavedFoodRequestSchema>;

export const DeleteSavedFoodResponseSchema = z.strictObject({
  ok: z.literal(true),
  id: SavedFoodIdSchema,
});

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function normalizeNullableLabel(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Normalizes signed zero (-0), trimmed text, and empty optional strings on parsed create payloads.
 */
export function normalizeCreateSavedFoodPayload(
  input: ParsedCreateSavedFoodRequest,
): ParsedCreateSavedFoodRequest {
  return {
    ...input,
    name: input.name.trim(),
    referenceAmount: normalizeZero(input.referenceAmount),
    defaultServingAmount:
      input.defaultServingAmount === null ? null : normalizeZero(input.defaultServingAmount),
    defaultServingLabel: normalizeNullableLabel(input.defaultServingLabel),
    kcal: normalizeZero(input.kcal),
    proteinG: normalizeZero(input.proteinG),
    carbsG: normalizeZero(input.carbsG),
    fatG: normalizeZero(input.fatG),
  };
}

/**
 * Normalizes defined fields on parsed partial update payloads without introducing undefined keys.
 */
export function normalizeUpdateSavedFoodPayload(
  input: ParsedUpdateSavedFoodRequest,
): ParsedUpdateSavedFoodRequest {
  const normalized: ParsedUpdateSavedFoodRequest = {};
  if (input.name !== undefined) normalized.name = input.name.trim();
  if (input.referenceAmount !== undefined) {
    normalized.referenceAmount = normalizeZero(input.referenceAmount);
  }
  if (input.referenceUnit !== undefined) normalized.referenceUnit = input.referenceUnit;
  if (input.defaultServingAmount !== undefined) {
    normalized.defaultServingAmount =
      input.defaultServingAmount === null ? null : normalizeZero(input.defaultServingAmount);
  }
  if (input.defaultServingLabel !== undefined) {
    normalized.defaultServingLabel = normalizeNullableLabel(input.defaultServingLabel);
  }
  if (input.kcal !== undefined) normalized.kcal = normalizeZero(input.kcal);
  if (input.proteinG !== undefined) normalized.proteinG = normalizeZero(input.proteinG);
  if (input.carbsG !== undefined) normalized.carbsG = normalizeZero(input.carbsG);
  if (input.fatG !== undefined) normalized.fatG = normalizeZero(input.fatG);
  return normalized;
}

/**
 * Converts a ZodError from Saved Food schemas into a 400 payload with per-field errors.
 */
export function extractSavedFoodFieldErrors(error: z.ZodError): {
  error: string;
  fieldErrors?: SavedFoodFieldErrors;
} {
  const fieldErrors: SavedFoodFieldErrors = {};
  let hasFieldError = false;

  for (const issue of error.issues) {
    const key = issue.path[0];
    if (typeof key === "string" && SAVED_FOOD_FIELD_SET.has(key)) {
      const field = key as SavedFoodField;
      if (!fieldErrors[field]) {
        fieldErrors[field] = issue.message;
        hasFieldError = true;
      }
    }
  }

  const summary = error.issues[0]?.message ?? "Invalid Saved Food payload.";
  return hasFieldError ? { error: summary, fieldErrors } : { error: summary };
}
