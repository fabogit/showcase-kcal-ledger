import {
  HydrationEntrySchema,
  normalizeCreateHydrationPayload,
  normalizeUpdateHydrationPayload,
  type HydrationEntry,
  type ParsedCreateHydrationRequest,
  type ParsedUpdateHydrationRequest,
} from "../shared/hydration.ts";

const HYDRATION_COLUMNS = `id,
  client_request_id,
  entry_date,
  logged_at,
  amount_ml,
  source,
  created_at,
  updated_at`;

const SELECT_HYDRATION_BY_DATE_SQL = `SELECT ${HYDRATION_COLUMNS}
FROM hydration_entries
WHERE entry_date = ?
ORDER BY logged_at ASC, created_at ASC, id ASC`;

const SELECT_HYDRATION_BY_CLIENT_REQUEST_ID_SQL = `SELECT ${HYDRATION_COLUMNS}
FROM hydration_entries
WHERE client_request_id = ?`;

const INSERT_HYDRATION_IDEMPOTENT_SQL = `INSERT INTO hydration_entries (
  id,
  client_request_id,
  entry_date,
  logged_at,
  amount_ml,
  source,
  created_at,
  updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(client_request_id) DO NOTHING
RETURNING ${HYDRATION_COLUMNS}`;

const DELETE_HYDRATION_BY_ID_SQL = `DELETE FROM hydration_entries WHERE id = ? RETURNING id`;

/**
 * Prepares the ordered Hydration Entries query for a single Diary Day inside a D1 batch read.
 */
export function prepareHydrationByDateStatement(
  db: D1Database,
  entryDate: string,
): D1PreparedStatement {
  return db.prepare(SELECT_HYDRATION_BY_DATE_SQL).bind(entryDate);
}

/**
 * Validates and maps a raw D1 hydration_entries row into a domain HydrationEntry.
 * Throws on corruption (never coercing to 0 ml) and logs structural diagnostics only.
 */
export function parseHydrationEntryRow(row: Record<string, unknown>): HydrationEntry {
  const candidate = {
    id: row.id,
    clientRequestId: row.client_request_id,
    entryDate: row.entry_date,
    loggedAt: row.logged_at,
    amountMl: row.amount_ml,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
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

  const inserted = await db
    .prepare(INSERT_HYDRATION_IDEMPOTENT_SQL)
    .bind(
      id,
      normalized.clientRequestId,
      normalized.entryDate,
      loggedAt,
      normalized.amountMl,
      normalized.source,
      nowIso,
      nowIso,
    )
    .first<Record<string, unknown>>();

  if (inserted) {
    return { hydration: parseHydrationEntryRow(inserted), created: true };
  }

  const existing = await db
    .prepare(SELECT_HYDRATION_BY_CLIENT_REQUEST_ID_SQL)
    .bind(normalized.clientRequestId)
    .first<Record<string, unknown>>();

  if (!existing) {
    return { conflictDeleted: true };
  }

  return { hydration: parseHydrationEntryRow(existing), created: false };
}

/**
 * Updates mutable fields on a Hydration Entry using a strict hardcoded column allowlist.
 * Returns null if no entry exists for the given id.
 */
export async function updateHydrationEntry(
  db: D1Database,
  id: string,
  input: ParsedUpdateHydrationRequest,
  nowIso: string = new Date().toISOString(),
): Promise<HydrationEntry | null> {
  const normalized = normalizeUpdateHydrationPayload(input);
  const assignments: string[] = [];
  const params: Array<string | number> = [];

  if (normalized.amountMl !== undefined) {
    assignments.push("amount_ml = ?");
    params.push(normalized.amountMl);
  }
  if (normalized.entryDate !== undefined) {
    assignments.push("entry_date = ?");
    params.push(normalized.entryDate);
  }
  if (normalized.loggedAt !== undefined) {
    assignments.push("logged_at = ?");
    params.push(normalized.loggedAt);
  }

  assignments.push("updated_at = ?");
  params.push(nowIso);
  params.push(id);

  const sql = `UPDATE hydration_entries
SET ${assignments.join(", ")}
WHERE id = ?
RETURNING ${HYDRATION_COLUMNS}`;

  const updated = await db
    .prepare(sql)
    .bind(...params)
    .first<Record<string, unknown>>();

  if (!updated) {
    return null;
  }

  return parseHydrationEntryRow(updated);
}

/**
 * Deletes a Hydration Entry by id and returns true when a row was removed.
 */
export async function deleteHydrationEntry(db: D1Database, id: string): Promise<boolean> {
  const deleted = await db.prepare(DELETE_HYDRATION_BY_ID_SQL).bind(id).first<{ id: string }>();
  return Boolean(deleted);
}
