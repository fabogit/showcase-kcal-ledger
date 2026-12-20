import {
  MealEntrySchema,
  normalizeCreateMealPayload,
  normalizeUpdateMealPayload,
  type DailySnapshot,
  type MealEntry,
  type ParsedCreateMealRequest,
  type ParsedUpdateMealRequest,
} from "../shared/diary.ts";
import { computeDailySummary, getLocalDateString } from "../shared/nutrition.ts";
import { parseHydrationEntryRow, prepareHydrationByDateStatement } from "./hydration.ts";
import { getOwnerSettings } from "./settings.ts";

const MEAL_COLUMNS = `id,
  client_request_id,
  entry_date,
  logged_at,
  meal_slot,
  name,
  kcal,
  protein_g,
  carbs_g,
  fat_g,
  source,
  assumption,
  raw_input,
  created_at,
  updated_at`;

const SELECT_MEALS_BY_DATE_SQL = `SELECT ${MEAL_COLUMNS}
FROM meal_entries
WHERE entry_date = ?
ORDER BY logged_at ASC, created_at ASC, id ASC`;

const SELECT_MEAL_BY_CLIENT_REQUEST_ID_SQL = `SELECT ${MEAL_COLUMNS}
FROM meal_entries
WHERE client_request_id = ?`;

const INSERT_MEAL_IDEMPOTENT_SQL = `INSERT INTO meal_entries (
  id,
  client_request_id,
  entry_date,
  logged_at,
  meal_slot,
  name,
  kcal,
  protein_g,
  carbs_g,
  fat_g,
  source,
  assumption,
  raw_input,
  created_at,
  updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(client_request_id) DO NOTHING
RETURNING ${MEAL_COLUMNS}`;

const DELETE_MEAL_BY_ID_SQL = `DELETE FROM meal_entries WHERE id = ? RETURNING id`;

/**
 * Validates and maps a raw D1 meal_entries row into a domain MealEntry.
 * Throws on corruption (never coercing to 0 kcal) and logs structural diagnostics without meal content.
 */
export function parseMealEntryRow(row: Record<string, unknown>): MealEntry {
  const candidate = {
    id: row.id,
    clientRequestId: row.client_request_id,
    entryDate: row.entry_date,
    loggedAt: row.logged_at,
    mealSlot: row.meal_slot ?? null,
    name: row.name,
    kcal: row.kcal,
    proteinG: row.protein_g,
    carbsG: row.carbs_g,
    fatG: row.fat_g,
    source: row.source,
    assumption: row.assumption ?? null,
    rawInput: row.raw_input ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };

  const parsed = MealEntrySchema.safeParse(candidate);
  if (!parsed.success) {
    console.error(
      JSON.stringify({
        event: "meal_entry_corrupted_row",
        id: typeof row.id === "string" ? row.id : "unknown",
        fields: parsed.error.issues.map((issue) => String(issue.path[0] ?? "root")),
      }),
    );
    throw new Error("Persisted meal entry failed integrity validation");
  }
  return parsed.data;
}

/**
 * Reads a Diary Day snapshot, reusing getOwnerSettings and computing deterministic Daily Summary totals.
 */
export async function getDailyDiary(
  db: D1Database,
  requestedDate?: string,
  now: Date = new Date(),
): Promise<DailySnapshot> {
  const settings = await getOwnerSettings(db);
  const entryDate = requestedDate ?? getLocalDateString(now, settings.timezone);

  const batchResults = await db.batch<Record<string, unknown>>([
    db.prepare(SELECT_MEALS_BY_DATE_SQL).bind(entryDate),
    prepareHydrationByDateStatement(db, entryDate),
  ]);
  const [mealsResult, hydrationResult] = batchResults;
  if (!mealsResult || !hydrationResult) {
    throw new Error("Daily diary batch query returned incomplete results");
  }

  const meals = mealsResult.results.map(parseMealEntryRow);
  const hydration = hydrationResult.results.map(parseHydrationEntryRow);
  const summary = computeDailySummary(entryDate, meals, hydration, settings);

  return {
    date: entryDate,
    meals,
    hydration,
    settings,
    summary,
  };
}

export type CreateMealResult = { meal: MealEntry; created: boolean } | { conflictDeleted: true };

/**
 * Atomically inserts a Meal Entry with transparent idempotency on client_request_id.
 * Returns created=true on first write, created=false with the existing row on retry,
 * or conflictDeleted=true if deleted concurrently between DO NOTHING and follow-up SELECT.
 */
export async function createMealEntry(
  db: D1Database,
  input: ParsedCreateMealRequest,
  nowIso: string = new Date().toISOString(),
): Promise<CreateMealResult> {
  const normalized = normalizeCreateMealPayload(input);
  const id = crypto.randomUUID();
  const loggedAt = normalized.loggedAt ?? nowIso;

  const inserted = await db
    .prepare(INSERT_MEAL_IDEMPOTENT_SQL)
    .bind(
      id,
      normalized.clientRequestId,
      normalized.entryDate,
      loggedAt,
      normalized.mealSlot,
      normalized.name,
      normalized.kcal,
      normalized.proteinG,
      normalized.carbsG,
      normalized.fatG,
      normalized.source,
      normalized.assumption,
      normalized.rawInput,
      nowIso,
      nowIso,
    )
    .first<Record<string, unknown>>();

  if (inserted) {
    return { meal: parseMealEntryRow(inserted), created: true };
  }

  const existing = await db
    .prepare(SELECT_MEAL_BY_CLIENT_REQUEST_ID_SQL)
    .bind(normalized.clientRequestId)
    .first<Record<string, unknown>>();

  if (!existing) {
    return { conflictDeleted: true };
  }

  return { meal: parseMealEntryRow(existing), created: false };
}

/**
 * Updates mutable fields on a Meal Entry using a strict hardcoded column allowlist.
 * Returns null if no entry exists for the given id.
 */
export async function updateMealEntry(
  db: D1Database,
  id: string,
  input: ParsedUpdateMealRequest,
  nowIso: string = new Date().toISOString(),
): Promise<MealEntry | null> {
  const normalized = normalizeUpdateMealPayload(input);
  const assignments: string[] = [];
  const params: Array<string | number | null> = [];

  if (normalized.entryDate !== undefined) {
    assignments.push("entry_date = ?");
    params.push(normalized.entryDate);
  }
  if (normalized.loggedAt !== undefined) {
    assignments.push("logged_at = ?");
    params.push(normalized.loggedAt);
  }
  if (normalized.mealSlot !== undefined) {
    assignments.push("meal_slot = ?");
    params.push(normalized.mealSlot);
  }
  if (normalized.name !== undefined) {
    assignments.push("name = ?");
    params.push(normalized.name);
  }
  if (normalized.kcal !== undefined) {
    assignments.push("kcal = ?");
    params.push(normalized.kcal);
  }
  if (normalized.proteinG !== undefined) {
    assignments.push("protein_g = ?");
    params.push(normalized.proteinG);
  }
  if (normalized.carbsG !== undefined) {
    assignments.push("carbs_g = ?");
    params.push(normalized.carbsG);
  }
  if (normalized.fatG !== undefined) {
    assignments.push("fat_g = ?");
    params.push(normalized.fatG);
  }
  if (normalized.assumption !== undefined) {
    assignments.push("assumption = ?");
    params.push(normalized.assumption);
  }

  assignments.push("updated_at = ?");
  params.push(nowIso);
  params.push(id);

  const sql = `UPDATE meal_entries
SET ${assignments.join(", ")}
WHERE id = ?
RETURNING ${MEAL_COLUMNS}`;

  const updated = await db
    .prepare(sql)
    .bind(...params)
    .first<Record<string, unknown>>();

  if (!updated) {
    return null;
  }

  return parseMealEntryRow(updated);
}

/**
 * Deletes a Meal Entry by id and returns true when a row was removed.
 */
export async function deleteMealEntry(db: D1Database, id: string): Promise<boolean> {
  const deleted = await db.prepare(DELETE_MEAL_BY_ID_SQL).bind(id).first<{ id: string }>();
  return Boolean(deleted);
}
