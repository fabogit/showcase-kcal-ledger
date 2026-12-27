import { and, asc, desc, eq, getTableColumns, ne, sql } from "drizzle-orm";
import { canonicalizeIsoDateTime } from "../shared/primitives.ts";
import {
  DEFAULT_SERVING_AMOUNT_REQUIRED_ERROR,
  SavedFoodListItemSchema,
  SavedFoodSchema,
  normalizeCreateSavedFoodPayload,
  normalizeSavedFoodName,
  normalizeUpdateSavedFoodPayload,
  type ParsedCreateSavedFoodRequest,
  type ParsedUpdateSavedFoodRequest,
  type SavedFood,
  type SavedFoodListItem,
} from "../shared/savedFoods.ts";
import { createDb } from "./db/client.ts";
import { isCheckConstraintError, isUniqueConstraintError } from "./db/errors.ts";
import { mealEntries, savedFoods } from "./db/schema.ts";

export const SAVED_FOOD_DUPLICATE_NAME_ERROR = "A Saved Food with this name already exists.";

function escapeLikePattern(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

function logCorruptedSavedFood(row: Record<string, unknown>, fields: string[]): void {
  console.error(
    JSON.stringify({
      event: "saved_food_corrupted_row",
      id: typeof row.id === "string" ? row.id : "unknown",
      fields,
    }),
  );
}

/**
 * Validates and maps a Drizzle saved_foods row into a domain SavedFood.
 * Throws on corruption and logs structural diagnostics without food names or nutrition values.
 */
export function parseSavedFoodRow(row: Record<string, unknown>): SavedFood {
  const candidate = {
    id: row.id,
    name: row.name,
    normalizedName: row.normalizedName,
    referenceAmount: row.referenceAmount,
    referenceUnit: row.referenceUnit,
    defaultServingAmount: row.defaultServingAmount ?? null,
    defaultServingLabel: row.defaultServingLabel ?? null,
    kcal: row.kcal,
    proteinG: row.proteinG,
    carbsG: row.carbsG,
    fatG: row.fatG,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };

  const parsed = SavedFoodSchema.safeParse(candidate);
  if (!parsed.success) {
    logCorruptedSavedFood(
      row,
      parsed.error.issues.map((issue) => String(issue.path[0] ?? "root")),
    );
    throw new Error("Persisted saved food failed integrity validation");
  }
  return parsed.data;
}

/**
 * Validates and maps a Drizzle saved_foods aggregate row (with usageCount and lastUsedAt)
 * into a domain SavedFoodListItem.
 */
export function parseSavedFoodListItemRow(row: Record<string, unknown>): SavedFoodListItem {
  const candidate = {
    id: row.id,
    name: row.name,
    normalizedName: row.normalizedName,
    referenceAmount: row.referenceAmount,
    referenceUnit: row.referenceUnit,
    defaultServingAmount: row.defaultServingAmount ?? null,
    defaultServingLabel: row.defaultServingLabel ?? null,
    kcal: row.kcal,
    proteinG: row.proteinG,
    carbsG: row.carbsG,
    fatG: row.fatG,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    usageCount: row.usageCount,
    lastUsedAt: row.lastUsedAt ?? null,
  };

  const parsed = SavedFoodListItemSchema.safeParse(candidate);
  if (!parsed.success) {
    logCorruptedSavedFood(
      row,
      parsed.error.issues.map((issue) => String(issue.path[0] ?? "root")),
    );
    throw new Error("Persisted saved food list item failed integrity validation");
  }
  return parsed.data;
}

async function querySavedFoodsWithUsage(
  db: D1Database,
  options: { likePattern: string | null; limit?: number },
): Promise<SavedFoodListItem[]> {
  const drizzleDb = createDb(db);
  const usageCountExpr = sql<number>`COUNT(${mealEntries.savedFoodId})`.as("usage_count");
  const lastUsedAtExpr = sql<string | null>`MAX(${mealEntries.loggedAt})`.as("last_used_at");

  const baseQuery = drizzleDb
    .select({
      ...getTableColumns(savedFoods),
      usageCount: usageCountExpr,
      lastUsedAt: lastUsedAtExpr,
    })
    .from(savedFoods)
    .leftJoin(mealEntries, eq(mealEntries.savedFoodId, savedFoods.id))
    .where(
      options.likePattern !== null
        ? sql`${savedFoods.normalizedName} LIKE ${options.likePattern} ESCAPE '\\'`
        : undefined,
    )
    .groupBy(savedFoods.id)
    .orderBy(
      desc(sql.identifier("usage_count")),
      sql`(${sql.identifier("last_used_at")} IS NULL) ASC`,
      desc(sql.identifier("last_used_at")),
      desc(savedFoods.updatedAt),
      asc(savedFoods.normalizedName),
      asc(savedFoods.id),
    );

  const rows = options.limit !== undefined ? await baseQuery.limit(options.limit) : await baseQuery;
  return rows.map((row) => parseSavedFoodListItemRow(row));
}

/**
 * Lists Saved Foods with optional diacritic-insensitive literal substring search,
 * ordered by usage frequency, recency (never-used last), updatedAt, normalizedName, and id.
 * Runs as a standalone Drizzle query (never inside db.batch()) per ADR-0005.
 */
export async function listSavedFoods(
  db: D1Database,
  rawQuery?: string,
): Promise<SavedFoodListItem[]> {
  const normalizedQuery = rawQuery !== undefined ? normalizeSavedFoodName(rawQuery) : "";
  const likePattern = normalizedQuery.length > 0 ? `%${escapeLikePattern(normalizedQuery)}%` : null;
  return querySavedFoodsWithUsage(db, { likePattern });
}

/**
 * Returns up to `limit` top Saved Foods ordered by usage frequency and recency
 * for bounded Gemini grounding context (reusing the shared list query).
 */
export async function listTopSavedFoods(
  db: D1Database,
  limit: number,
): Promise<SavedFoodListItem[]> {
  if (!Number.isInteger(limit) || limit <= 0) {
    return [];
  }
  return querySavedFoodsWithUsage(db, { likePattern: null, limit });
}

/**
 * Looks up a single Saved Food by exact normalized_name using the UNIQUE index.
 */
export async function findSavedFoodByNormalizedName(
  db: D1Database,
  normalizedName: string,
): Promise<SavedFood | null> {
  if (!normalizedName) {
    return null;
  }
  const row = await createDb(db)
    .select()
    .from(savedFoods)
    .where(eq(savedFoods.normalizedName, normalizedName))
    .get();
  return row ? parseSavedFoodRow(row) : null;
}

export type CreateSavedFoodResult = { food: SavedFood } | { conflict: true };

/**
 * Atomically inserts a Saved Food enforcing uniqueness on normalized_name.
 * Returns conflict=true when a food with the same normalized name already exists.
 */
export async function createSavedFood(
  db: D1Database,
  input: ParsedCreateSavedFoodRequest,
  nowIso: string = new Date().toISOString(),
): Promise<CreateSavedFoodResult> {
  const normalized = normalizeCreateSavedFoodPayload(input);
  const canonicalNow = canonicalizeIsoDateTime(nowIso);
  const normalizedName = normalizeSavedFoodName(normalized.name);
  const id = crypto.randomUUID();

  const [inserted] = await createDb(db)
    .insert(savedFoods)
    .values({
      id,
      name: normalized.name,
      normalizedName,
      referenceAmount: normalized.referenceAmount,
      referenceUnit: normalized.referenceUnit,
      defaultServingAmount: normalized.defaultServingAmount,
      defaultServingLabel: normalized.defaultServingLabel,
      kcal: normalized.kcal,
      proteinG: normalized.proteinG,
      carbsG: normalized.carbsG,
      fatG: normalized.fatG,
      createdAt: canonicalNow,
      updatedAt: canonicalNow,
    })
    .onConflictDoNothing({ target: savedFoods.normalizedName })
    .returning();

  if (!inserted) {
    return { conflict: true };
  }

  return { food: parseSavedFoodRow(inserted) };
}

export type UpdateSavedFoodResult =
  | { food: SavedFood }
  | { notFound: true }
  | { conflict: true }
  | { invalidDefaultServing: true };

/**
 * Updates mutable fields on a Saved Food using a strict hardcoded allowlist.
 * Always sets updatedAt so an empty patch cannot trigger Drizzle's "No values to set" error.
 * Preserves 404 precedence on missing IDs, maps cross-row UNIQUE collisions to conflict=true,
 * and maps verified 1A-ii partial-PATCH CHECK failures to invalidDefaultServing=true.
 */
export async function updateSavedFood(
  db: D1Database,
  id: string,
  input: ParsedUpdateSavedFoodRequest,
  nowIso: string = new Date().toISOString(),
): Promise<UpdateSavedFoodResult> {
  const normalized = normalizeUpdateSavedFoodPayload(input);
  const canonicalNow = canonicalizeIsoDateTime(nowIso);
  const patch: Partial<typeof savedFoods.$inferInsert> & { updatedAt: string } = {
    updatedAt: canonicalNow,
  };

  if (normalized.name !== undefined) {
    patch.name = normalized.name;
    patch.normalizedName = normalizeSavedFoodName(normalized.name);
  }
  if (normalized.referenceAmount !== undefined) {
    patch.referenceAmount = normalized.referenceAmount;
  }
  if (normalized.referenceUnit !== undefined) {
    patch.referenceUnit = normalized.referenceUnit;
  }
  if (normalized.defaultServingAmount !== undefined) {
    patch.defaultServingAmount = normalized.defaultServingAmount;
  }
  if (normalized.defaultServingLabel !== undefined) {
    patch.defaultServingLabel = normalized.defaultServingLabel;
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

  const drizzleDb = createDb(db);
  try {
    const [updated] = await drizzleDb
      .update(savedFoods)
      .set(patch)
      .where(eq(savedFoods.id, id))
      .returning();

    if (!updated) {
      return { notFound: true };
    }

    return { food: parseSavedFoodRow(updated) };
  } catch (error) {
    if (patch.normalizedName !== undefined && isUniqueConstraintError(error)) {
      const colliding = await drizzleDb
        .select({ id: savedFoods.id })
        .from(savedFoods)
        .where(and(eq(savedFoods.normalizedName, patch.normalizedName), ne(savedFoods.id, id)))
        .get();
      if (colliding) {
        return { conflict: true };
      }
    }

    const touchesDefaultServingRule =
      patch.referenceUnit !== undefined ||
      patch.defaultServingAmount !== undefined ||
      patch.defaultServingLabel !== undefined;
    if (touchesDefaultServingRule && isCheckConstraintError(error)) {
      const existing = await drizzleDb
        .select({
          referenceUnit: savedFoods.referenceUnit,
          defaultServingAmount: savedFoods.defaultServingAmount,
          defaultServingLabel: savedFoods.defaultServingLabel,
        })
        .from(savedFoods)
        .where(eq(savedFoods.id, id))
        .get();

      if (existing) {
        const effectiveUnit =
          patch.referenceUnit !== undefined ? patch.referenceUnit : existing.referenceUnit;
        const effectiveAmount =
          patch.defaultServingAmount !== undefined
            ? patch.defaultServingAmount
            : existing.defaultServingAmount;
        const effectiveLabel =
          patch.defaultServingLabel !== undefined
            ? patch.defaultServingLabel
            : existing.defaultServingLabel;

        if (effectiveUnit !== "serving" && effectiveLabel !== null && effectiveAmount === null) {
          return { invalidDefaultServing: true };
        }
      }
    }

    throw error;
  }
}

/**
 * Deletes a Saved Food by id and returns true when a row was removed.
 * Referenced meal_entries rows keep their Immutable Snapshot with saved_food_id set to NULL.
 */
export async function deleteSavedFood(db: D1Database, id: string): Promise<boolean> {
  const [deleted] = await createDb(db)
    .delete(savedFoods)
    .where(eq(savedFoods.id, id))
    .returning({ id: savedFoods.id });
  return Boolean(deleted);
}

export { DEFAULT_SERVING_AMOUNT_REQUIRED_ERROR };
