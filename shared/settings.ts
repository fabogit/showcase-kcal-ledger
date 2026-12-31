import { z } from "zod";
import { isValidIanaTimeZone } from "./timezone.ts";

export const DAILY_KCAL_MIN = 1;
export const DAILY_KCAL_MAX = 20000;
export const DAILY_PROTEIN_MAX = 1000;
export const DAILY_CARBS_MAX = 1500;
export const DAILY_FAT_MAX = 500;
export const DAILY_WATER_MAX = 15000;

export const EstimationModeSchema = z.enum(["hybrid", "ai_only", "manual"], {
  error: "Estimation mode must be hybrid, ai_only, or manual.",
});
export type EstimationMode = z.infer<typeof EstimationModeSchema>;

export const SETTINGS_FIELDS = [
  "dailyKcalTarget",
  "dailyProteinTargetG",
  "dailyCarbsTargetG",
  "dailyFatTargetG",
  "dailyWaterTargetMl",
  "timezone",
  "defaultEstimationMode",
  "enablePublicDatasets",
] as const;

export type SettingsField = (typeof SETTINGS_FIELDS)[number];
export type SettingsFieldErrors = Partial<Record<SettingsField, string>>;

const SETTINGS_FIELD_SET: ReadonlySet<string> = new Set(SETTINGS_FIELDS);

export const UpdateSettingsRequestSchema = z.strictObject({
  dailyKcalTarget: z
    .number({ error: "Enter a whole number for calories." })
    .int("Calories must be a whole number.")
    .min(DAILY_KCAL_MIN, `Calories must be between ${DAILY_KCAL_MIN} and ${DAILY_KCAL_MAX} kcal.`)
    .max(DAILY_KCAL_MAX, `Calories must be between ${DAILY_KCAL_MIN} and ${DAILY_KCAL_MAX} kcal.`),
  dailyProteinTargetG: z
    .number({ error: "Enter a valid number for protein." })
    .min(0, `Protein must be between 0 and ${DAILY_PROTEIN_MAX} g.`)
    .max(DAILY_PROTEIN_MAX, `Protein must be between 0 and ${DAILY_PROTEIN_MAX} g.`),
  dailyCarbsTargetG: z
    .number({ error: "Enter a valid number for carbs." })
    .min(0, `Carbs must be between 0 and ${DAILY_CARBS_MAX} g.`)
    .max(DAILY_CARBS_MAX, `Carbs must be between 0 and ${DAILY_CARBS_MAX} g.`),
  dailyFatTargetG: z
    .number({ error: "Enter a valid number for fat." })
    .min(0, `Fat must be between 0 and ${DAILY_FAT_MAX} g.`)
    .max(DAILY_FAT_MAX, `Fat must be between 0 and ${DAILY_FAT_MAX} g.`),
  dailyWaterTargetMl: z
    .number({ error: "Enter a whole number for hydration." })
    .int("Hydration must be a whole number in ml.")
    .min(0, `Hydration must be between 0 and ${DAILY_WATER_MAX} ml.`)
    .max(DAILY_WATER_MAX, `Hydration must be between 0 and ${DAILY_WATER_MAX} ml.`),
  timezone: z
    .string({ error: "Time zone is required." })
    .min(1, "Time zone is required.")
    .max(100, "Time zone is too long.")
    .refine(isValidIanaTimeZone, "Enter a valid canonical IANA time zone."),
  defaultEstimationMode: EstimationModeSchema,
  enablePublicDatasets: z.boolean({
    error: "Public dataset setting must be enabled or disabled.",
  }),
});
export type UpdateSettingsRequest = z.infer<typeof UpdateSettingsRequestSchema>;

export const UserSettingsSchema = z.strictObject({
  ...UpdateSettingsRequestSchema.shape,
  // Structural check only: server responses may carry a canonical workerd zone absent from a non-V8 browser's Intl set.
  timezone: z
    .string({ error: "Time zone is required." })
    .min(1, "Time zone is required.")
    .max(100, "Time zone is too long."),
  updatedAt: z.iso.datetime().nullable(),
});
export type UserSettings = z.infer<typeof UserSettingsSchema>;

export const DEFAULT_USER_SETTINGS: UserSettings = {
  dailyKcalTarget: 2000,
  dailyProteinTargetG: 150,
  dailyCarbsTargetG: 220,
  dailyFatTargetG: 70,
  dailyWaterTargetMl: 2000,
  timezone: "UTC",
  defaultEstimationMode: "hybrid",
  enablePublicDatasets: false,
  updatedAt: null,
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * Normalizes signed zero (-0) values so numeric targets serialize cleanly across runtimes.
 */
export function normalizeSettingsPayload(input: UpdateSettingsRequest): UpdateSettingsRequest {
  return {
    dailyKcalTarget: normalizeZero(input.dailyKcalTarget),
    dailyProteinTargetG: normalizeZero(input.dailyProteinTargetG),
    dailyCarbsTargetG: normalizeZero(input.dailyCarbsTargetG),
    dailyFatTargetG: normalizeZero(input.dailyFatTargetG),
    dailyWaterTargetMl: normalizeZero(input.dailyWaterTargetMl),
    timezone: input.timezone,
    defaultEstimationMode: input.defaultEstimationMode,
    enablePublicDatasets: input.enablePublicDatasets,
  };
}

/**
 * Converts a ZodError from UpdateSettingsRequestSchema into a 400 payload with
 * optional per-field validation messages.
 */
export function extractSettingsFieldErrors(error: z.ZodError): {
  error: string;
  fieldErrors?: SettingsFieldErrors;
} {
  const fieldErrors: SettingsFieldErrors = {};
  let hasFieldError = false;

  for (const issue of error.issues) {
    const key = issue.path[0];
    if (typeof key === "string" && SETTINGS_FIELD_SET.has(key)) {
      const field = key as SettingsField;
      if (!fieldErrors[field]) {
        fieldErrors[field] = issue.message;
        hasFieldError = true;
      }
    }
  }

  const summary = error.issues[0]?.message ?? "Invalid settings payload.";
  return hasFieldError ? { error: summary, fieldErrors } : { error: summary };
}
