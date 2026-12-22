import { asc, eq } from "drizzle-orm";
import {
  HydrationEntrySchema,
  normalizeCreateHydrationPayload,
  normalizeUpdateHydrationPayload,
  type HydrationEntry,
  type ParsedCreateHydrationRequest,
  type ParsedUpdateHydrationRequest,
} from "../shared/hydration.ts";
import { createDb, type AppDb } from "./db/client.ts";
import { hydrationEntries } from "./db/schema.ts";

/**
 * Builds the ordered Hydration Entries query for a single Diary Day inside a Drizzle D1 batch read.
 */
export function buildHydrationByDateQuery(db: AppDb, entryDate: string) {
  return db
    .select()
    .from(hydrationEntries)
    .where(eq(hydrationEntries.entryDate, entryDate))
    .orderBy(
      asc(hydrationEntries.loggedAt),
      asc(hydrationEntries.createdAt),
      asc(hydrationEntries.id),
    );
}

/**
 * Validates and maps a Drizzle hydration_entries row into a domain HydrationEntry.
 * Throws on corruption (never coercing to 0 ml) and logs structural diagnostics only.
 */
export function parseHydrationEntryRow(row: Record<string, unknown>): HydrationEntry {
  const candidate = {
    id: row.id,
    clientRequestId: row.clientRequestId,
    entryDate: row.entryDate,
    loggedAt: row.loggedAt,
    amountMl: row.amountMl,
    source: row.source,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };

  const parsed = HydrationEntrySchema.safeParse(candidate);
  if (!parsed.success) {
    console.error(
      JSON.stringify({
        event: "hydration_entry_corrupted_row",
        id: typeof row.id === "string" ? row.id : "unknown",
        fields: parsed.error.issues.map((issue) => String(issue.path[0] ?? "root")),
      }),
    );
    throw new Error("Persisted hydration entry failed integrity validation");
  }
  return parsed.data;
}

export type CreateHydrationResult =
  | { hydration: HydrationEntry; created: boolean }
  | { conflictDeleted: true };

/**
 * Atomically inserts a Hydration Entry with transparent idempotency on client_request_id.
 * Returns created=true on first write, created=false with the existing row on retry,
 * or conflictDeleted=true if deleted concurrently between DO NOTHING and follow-up SELECT.
 */
export async function createHydrationEntry(
  db: D1Database,
  input: ParsedCreateHydrationRequest,
  nowIso: string = new Date().toISOString(),
): Promise<CreateHydrationResult> {
  const normalized = normalizeCreateHydrationPayload(input);
  const id = crypto.randomUUID();
  const loggedAt = normalized.loggedAt ?? nowIso;
  const drizzleDb = createDb(db);

  const [inserted] = await drizzleDb
    .insert(hydrationEntries)
    .values({
      id,
      clientRequestId: normalized.clientRequestId,
      entryDate: normalized.entryDate,
      loggedAt,
      amountMl: normalized.amountMl,
      source: normalized.source,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .onConflictDoNothing({ target: hydrationEntries.clientRequestId })
    .returning();

  if (inserted) {
    return { hydration: parseHydrationEntryRow(inserted), created: true };
  }

  const existing = await drizzleDb
    .select()
    .from(hydrationEntries)
    .where(eq(hydrationEntries.clientRequestId, normalized.clientRequestId))
    .get();

  if (!existing) {
    return { conflictDeleted: true };
  }

  return { hydration: parseHydrationEntryRow(existing), created: false };
}

/**
 * Updates mutable fields on a Hydration Entry using a strict allowlist.
 * Always sets updatedAt so an empty patch object cannot trigger Drizzle's "No values to set" error.
 * Returns null if no entry exists for the given id.
 */
export async function updateHydrationEntry(
  db: D1Database,
  id: string,
  input: ParsedUpdateHydrationRequest,
  nowIso: string = new Date().toISOString(),
): Promise<HydrationEntry | null> {
  const normalized = normalizeUpdateHydrationPayload(input);
  const patch: Partial<typeof hydrationEntries.$inferInsert> & { updatedAt: string } = {
    updatedAt: nowIso,
  };

  if (normalized.amountMl !== undefined) {
    patch.amountMl = normalized.amountMl;
  }
  if (normalized.entryDate !== undefined) {
    patch.entryDate = normalized.entryDate;
  }
  if (normalized.loggedAt !== undefined) {
    patch.loggedAt = normalized.loggedAt;
  }

  const [updated] = await createDb(db)
    .update(hydrationEntries)
    .set(patch)
    .where(eq(hydrationEntries.id, id))
    .returning();

  if (!updated) {
    return null;
  }

  return parseHydrationEntryRow(updated);
}

/**
 * Deletes a Hydration Entry by id and returns true when a row was removed.
 */
export async function deleteHydrationEntry(db: D1Database, id: string): Promise<boolean> {
  const [deleted] = await createDb(db)
    .delete(hydrationEntries)
    .where(eq(hydrationEntries.id, id))
    .returning({ id: hydrationEntries.id });
  return Boolean(deleted);
}
