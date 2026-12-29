import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  DAILY_CARBS_MAX,
  DAILY_FAT_MAX,
  DAILY_KCAL_MAX,
  DAILY_KCAL_MIN,
  DAILY_PROTEIN_MAX,
  DAILY_WATER_MAX,
  DEFAULT_USER_SETTINGS,
  EstimationModeSchema,
  normalizeSettingsPayload,
  type UpdateSettingsRequest,
  type UserSettings,
} from "../shared/settings.ts";
import { isValidIanaTimeZone } from "../shared/timezone.ts";
import { createDb } from "./db/client.ts";
import { userSettings } from "./db/schema.ts";

function warnCorruptedField(field: string, fallback: string | number | null): void {
  console.warn(
    JSON.stringify({
      event: "settings_corrupted_row_field",
      field,
      fallback,
    }),
  );
}

function sanitizeInteger(
  value: unknown,
  min: number,
  max: number,
  field: string,
  fallback: number,
): number {
  if (typeof value === "number" && Number.isInteger(value) && value >= min && value <= max) {
    return value === 0 ? 0 : value;
  }
  warnCorruptedField(field, fallback);
  return fallback;
}

function sanitizeNumber(
  value: unknown,
  min: number,
  max: number,
  field: string,
  fallback: number,
): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= min && value <= max) {
    return value === 0 ? 0 : value;
  }
  warnCorruptedField(field, fallback);
  return fallback;
}

function sanitizeTimeZone(value: unknown): string {
  if (typeof value === "string" && isValidIanaTimeZone(value)) {
    return value;
  }
  warnCorruptedField("timezone", DEFAULT_USER_SETTINGS.timezone);
  return DEFAULT_USER_SETTINGS.timezone;
}

function sanitizeEstimationMode(value: unknown): UserSettings["defaultEstimationMode"] {
  const parsed = EstimationModeSchema.safeParse(value);
  if (parsed.success) {
    return parsed.data;
  }
  warnCorruptedField("default_estimation_mode", DEFAULT_USER_SETTINGS.defaultEstimationMode);
  return DEFAULT_USER_SETTINGS.defaultEstimationMode;
}

function sanitizeBooleanFlag(value: unknown, field: string, fallback: boolean): boolean {
  if (value === 0) {
    return false;
  }
  if (value === 1) {
    return true;
  }
  warnCorruptedField(field, fallback ? 1 : 0);
  return fallback;
}

const ISO_DATETIME_SCHEMA = z.iso.datetime();

function sanitizeUpdatedAt(value: unknown): string | null {
  const parsed = ISO_DATETIME_SCHEMA.safeParse(value);
  if (parsed.success) {
    return parsed.data;
  }
  warnCorruptedField("updated_at", null);
  return null;
}

/**
 * Parses and sanitizes a Drizzle user_settings row without blind casts so corrupted
 * columns degrade safely to defaults with a structured snake_case warning instead of 500.
 */
export function sanitizeUserSettingsRow(row: Record<string, unknown>): UserSettings {
  return {
    dailyKcalTarget: sanitizeInteger(
      row.dailyKcalTarget,
      DAILY_KCAL_MIN,
      DAILY_KCAL_MAX,
      "daily_kcal_target",
      DEFAULT_USER_SETTINGS.dailyKcalTarget,
    ),
    dailyProteinTargetG: sanitizeNumber(
      row.dailyProteinTargetG,
      0,
      DAILY_PROTEIN_MAX,
      "daily_protein_target_g",
      DEFAULT_USER_SETTINGS.dailyProteinTargetG,
    ),
    dailyCarbsTargetG: sanitizeNumber(
      row.dailyCarbsTargetG,
      0,
      DAILY_CARBS_MAX,
      "daily_carbs_target_g",
      DEFAULT_USER_SETTINGS.dailyCarbsTargetG,
    ),
    dailyFatTargetG: sanitizeNumber(
      row.dailyFatTargetG,
      0,
      DAILY_FAT_MAX,
      "daily_fat_target_g",
      DEFAULT_USER_SETTINGS.dailyFatTargetG,
    ),
    dailyWaterTargetMl: sanitizeInteger(
      row.dailyWaterTargetMl,
      0,
      DAILY_WATER_MAX,
      "daily_water_target_ml",
      DEFAULT_USER_SETTINGS.dailyWaterTargetMl,
    ),
    timezone: sanitizeTimeZone(row.timezone),
    defaultEstimationMode: sanitizeEstimationMode(row.defaultEstimationMode),
    enablePublicDatasets: sanitizeBooleanFlag(
      row.enablePublicDatasets,
      "enable_public_datasets",
      DEFAULT_USER_SETTINGS.enablePublicDatasets,
    ),
    updatedAt: sanitizeUpdatedAt(row.updatedAt),
  };
}

/**
 * Reads the singleton Owner Daily Targets row (id = 1) without mutating D1.
 */
export async function getOwnerSettings(db: D1Database): Promise<UserSettings> {
  const row = await createDb(db).select().from(userSettings).where(eq(userSettings.id, 1)).get();
  if (!row) {
    return { ...DEFAULT_USER_SETTINGS };
  }
  return sanitizeUserSettingsRow(row);
}

/**
 * Atomically inserts or updates the singleton Owner Daily Targets row (id = 1).
 */
export async function upsertOwnerSettings(
  db: D1Database,
  input: UpdateSettingsRequest,
  nowIso: string = new Date().toISOString(),
): Promise<UserSettings> {
  const normalized = normalizeSettingsPayload(input);
  const settingsValues = {
    dailyKcalTarget: normalized.dailyKcalTarget,
    dailyProteinTargetG: normalized.dailyProteinTargetG,
    dailyCarbsTargetG: normalized.dailyCarbsTargetG,
    dailyFatTargetG: normalized.dailyFatTargetG,
    dailyWaterTargetMl: normalized.dailyWaterTargetMl,
    timezone: normalized.timezone,
    defaultEstimationMode: normalized.defaultEstimationMode,
    enablePublicDatasets: normalized.enablePublicDatasets ? 1 : 0,
    updatedAt: nowIso,
  };

  const [row] = await createDb(db)
    .insert(userSettings)
    .values({ id: 1, ...settingsValues })
    .onConflictDoUpdate({
      target: userSettings.id,
      set: settingsValues,
    })
    .returning();

  if (!row) {
    throw new Error("Upserted user_settings row was not returned");
  }
  return sanitizeUserSettingsRow(row);
}
