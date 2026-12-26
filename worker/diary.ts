import { asc, eq } from "drizzle-orm";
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
import { createDb } from "./db/client.ts";
import { isForeignKeyConstraintError } from "./db/errors.ts";
import { mealEntries } from "./db/schema.ts";
import { buildHydrationByDateQuery, parseHydrationEntryRow } from "./hydration.ts";
import { getOwnerSettings } from "./settings.ts";

/**
 * Validates and maps a Drizzle meal_entries row into a domain MealEntry.
 * Throws on corruption (never coercing to 0 kcal) and logs structural diagnostics without meal content.
 */
export function parseMealEntryRow(row: Record<string, unknown>): MealEntry {
  const candidate = {
    id: row.id,
    clientRequestId: row.clientRequestId,
    entryDate: row.entryDate,
    loggedAt: row.loggedAt,
    mealSlot: row.mealSlot ?? null,
    name: row.name,
    kcal: row.kcal,
    proteinG: row.proteinG,
    carbsG: row.carbsG,
    fatG: row.fatG,
    source: row.source,
    assumption: row.assumption ?? null,
    rawInput: row.rawInput ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    savedFoodId: row.savedFoodId ?? null,
    loggedAmount: row.loggedAmount ?? null,
    loggedUnit: row.loggedUnit ?? null,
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
 * Reads a Diary Day snapshot, reusing getOwnerSettings and executing both entry queries
 * inside a single atomic D1 batch read before computing deterministic Daily Summary totals.
 */
export async function getDailyDiary(
  db: D1Database,
  requestedDate?: string,
  now: Date = new Date(),
): Promise<DailySnapshot> {
  const settings = await getOwnerSettings(db);
  const entryDate = requestedDate ?? getLocalDateString(now, settings.timezone);
  const drizzleDb = createDb(db);

  const [mealRows, hydrationRows] = await drizzleDb.batch([
    drizzleDb
      .select()
      .from(mealEntries)
      .where(eq(mealEntries.entryDate, entryDate))
      .orderBy(asc(mealEntries.loggedAt), asc(mealEntries.createdAt), asc(mealEntries.id)),
    buildHydrationByDateQuery(drizzleDb, entryDate),
  ]);

  const meals = mealRows.map(parseMealEntryRow);
  const hydration = hydrationRows.map(parseHydrationEntryRow);
  const summary = computeDailySummary(entryDate, meals, hydration, settings);

  return {
    date: entryDate,
    meals,
    hydration,
    settings,
    summary,
  };
}

export type CreateMealResult =
  | { meal: MealEntry; created: boolean }
  | { conflictDeleted: true }
  | { invalidSavedFoodId: true };

/**
 * Atomically inserts a Meal Entry with transparent idempotency on client_request_id.
 * Returns created=true on first write, created=false with the existing row on retry,
 * conflictDeleted=true if deleted concurrently between DO NOTHING and follow-up SELECT,
 * or invalidSavedFoodId=true if a referenced saved_food_id fails the SQLite FK check.
 */
export async function createMealEntry(
  db: D1Database,
  input: ParsedCreateMealRequest,
  nowIso: string = new Date().toISOString(),
): Promise<CreateMealResult> {
  const normalized = normalizeCreateMealPayload(input);
  const id = crypto.randomUUID();
  const loggedAt = normalized.loggedAt ?? nowIso;
  const drizzleDb = createDb(db);

  let inserted: typeof mealEntries.$inferSelect | undefined;
  try {
    [inserted] = await drizzleDb
      .insert(mealEntries)
      .values({
        id,
        clientRequestId: normalized.clientRequestId,
        entryDate: normalized.entryDate,
        loggedAt,
        mealSlot: normalized.mealSlot,
        name: normalized.name,
        kcal: normalized.kcal,
        proteinG: normalized.proteinG,
        carbsG: normalized.carbsG,
        fatG: normalized.fatG,
        source: normalized.source,
        assumption: normalized.assumption,
        rawInput: normalized.rawInput,
        createdAt: nowIso,
        updatedAt: nowIso,
        savedFoodId: normalized.savedFoodId,
        loggedAmount: normalized.loggedAmount,
        loggedUnit: normalized.loggedUnit,
      })
      .onConflictDoNothing({ target: mealEntries.clientRequestId })
      .returning();
  } catch (error) {
    if (normalized.savedFoodId !== null && isForeignKeyConstraintError(error)) {
      return { invalidSavedFoodId: true };
    }
    throw error;
  }

  if (inserted) {
    return { meal: parseMealEntryRow(inserted), created: true };
  }

  const existing = await drizzleDb
    .select()
    .from(mealEntries)
    .where(eq(mealEntries.clientRequestId, normalized.clientRequestId))
    .get();

  if (!existing) {
    return { conflictDeleted: true };
  }

  return { meal: parseMealEntryRow(existing), created: false };
}

/**
 * Updates mutable fields on a Meal Entry using a strict allowlist.
 * Explicit null clears nullable columns (mealSlot, assumption); undefined skips them.
 * Always sets updatedAt so an empty patch object cannot trigger Drizzle's "No values to set" error.
 * Returns null if no entry exists for the given id.
 */
export async function updateMealEntry(
  db: D1Database,
  id: string,
  input: ParsedUpdateMealRequest,
  nowIso: string = new Date().toISOString(),
): Promise<MealEntry | null> {
  const normalized = normalizeUpdateMealPayload(input);
  const patch: Partial<typeof mealEntries.$inferInsert> & { updatedAt: string } = {
    updatedAt: nowIso,
  };

  if (normalized.entryDate !== undefined) {
    patch.entryDate = normalized.entryDate;
  }
  if (normalized.loggedAt !== undefined) {
    patch.loggedAt = normalized.loggedAt;
  }
  if (normalized.mealSlot !== undefined) {
    patch.mealSlot = normalized.mealSlot;
  }
  if (normalized.name !== undefined) {
    patch.name = normalized.name;
  }
  if (normalized.kcal !== undefined) {
    patch.kcal = normalized.kcal;
  }
  if (normalized.proteinG !== undefined) {
    patch.proteinG = normalized.proteinG;
  }
  if (normalized.carbsG !== undefined) {
    patch.carbsG = normalized.carbsG;
  }
  if (normalized.fatG !== undefined) {
    patch.fatG = normalized.fatG;
  }
  if (normalized.assumption !== undefined) {
    patch.assumption = normalized.assumption;
  }
  if (normalized.loggedAmount !== undefined) {
    patch.loggedAmount = normalized.loggedAmount;
  }
  if (normalized.loggedUnit !== undefined) {
    patch.loggedUnit = normalized.loggedUnit;
  }

  const [updated] = await createDb(db)
    .update(mealEntries)
    .set(patch)
    .where(eq(mealEntries.id, id))
    .returning();

  if (!updated) {
    return null;
  }

  return parseMealEntryRow(updated);
}

/**
 * Deletes a Meal Entry by id and returns true when a row was removed.
 */
export async function deleteMealEntry(db: D1Database, id: string): Promise<boolean> {
  const [deleted] = await createDb(db)
    .delete(mealEntries)
    .where(eq(mealEntries.id, id))
    .returning({ id: mealEntries.id });
  return Boolean(deleted);
}
