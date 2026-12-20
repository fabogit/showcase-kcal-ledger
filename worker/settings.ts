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

const SELECT_SETTINGS_SQL = `SELECT
  daily_kcal_target,
  daily_protein_target_g,
  daily_carbs_target_g,
  daily_fat_target_g,
  daily_water_target_ml,
  timezone,
  default_estimation_mode,
  updated_at
FROM user_settings
WHERE id = 1`;

const UPSERT_SETTINGS_SQL = `INSERT INTO user_settings (
  id,
  daily_kcal_target,
  daily_protein_target_g,
  daily_carbs_target_g,
  daily_fat_target_g,
  daily_water_target_ml,
  timezone,
  default_estimation_mode,
  updated_at
) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
  daily_kcal_target = excluded.daily_kcal_target,
  daily_protein_target_g = excluded.daily_protein_target_g,
  daily_carbs_target_g = excluded.daily_carbs_target_g,
  daily_fat_target_g = excluded.daily_fat_target_g,
  daily_water_target_ml = excluded.daily_water_target_ml,
  timezone = excluded.timezone,
  default_estimation_mode = excluded.default_estimation_mode,
  updated_at = excluded.updated_at
RETURNING
  daily_kcal_target,
  daily_protein_target_g,
  daily_carbs_target_g,
  daily_fat_target_g,
  daily_water_target_ml,
  timezone,
  default_estimation_mode,
  updated_at`;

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
 * Parses and sanitizes a raw D1 user_settings row without blind casts so corrupted
 * columns degrade safely to defaults with a structured warning instead of 500.
 */
export function sanitizeUserSettingsRow(row: Record<string, unknown>): UserSettings {
  return {
    dailyKcalTarget: sanitizeInteger(
      row.daily_kcal_target,
      DAILY_KCAL_MIN,
      DAILY_KCAL_MAX,
      "daily_kcal_target",
      DEFAULT_USER_SETTINGS.dailyKcalTarget,
    ),
    dailyProteinTargetG: sanitizeNumber(
      row.daily_protein_target_g,
      0,
      DAILY_PROTEIN_MAX,
      "daily_protein_target_g",
      DEFAULT_USER_SETTINGS.dailyProteinTargetG,
    ),
    dailyCarbsTargetG: sanitizeNumber(
      row.daily_carbs_target_g,
      0,
      DAILY_CARBS_MAX,
      "daily_carbs_target_g",
      DEFAULT_USER_SETTINGS.dailyCarbsTargetG,
    ),
    dailyFatTargetG: sanitizeNumber(
      row.daily_fat_target_g,
      0,
      DAILY_FAT_MAX,
      "daily_fat_target_g",
      DEFAULT_USER_SETTINGS.dailyFatTargetG,
    ),
    dailyWaterTargetMl: sanitizeInteger(
      row.daily_water_target_ml,
      0,
      DAILY_WATER_MAX,
      "daily_water_target_ml",
      DEFAULT_USER_SETTINGS.dailyWaterTargetMl,
    ),
    timezone: sanitizeTimeZone(row.timezone),
    defaultEstimationMode: sanitizeEstimationMode(row.default_estimation_mode),
    updatedAt: sanitizeUpdatedAt(row.updated_at),
  };
}

/**
 * Reads the singleton Owner Daily Targets row (id = 1) without mutating D1.
 */
export async function getOwnerSettings(db: D1Database): Promise<UserSettings> {
  const row = await db.prepare(SELECT_SETTINGS_SQL).first<Record<string, unknown>>();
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
  const row = await db
    .prepare(UPSERT_SETTINGS_SQL)
    .bind(
      normalized.dailyKcalTarget,
      normalized.dailyProteinTargetG,
      normalized.dailyCarbsTargetG,
      normalized.dailyFatTargetG,
      normalized.dailyWaterTargetMl,
      normalized.timezone,
      normalized.defaultEstimationMode,
      nowIso,
    )
    .first<Record<string, unknown>>();

  if (!row) {
    throw new Error("Upserted user_settings row was not returned");
  }
  return sanitizeUserSettingsRow(row);
}
