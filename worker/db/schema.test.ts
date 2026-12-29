import type { DatabaseSync } from "node:sqlite";
import {
  getTableConfig,
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
  type SQLiteTable,
} from "drizzle-orm/sqlite-core";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { createTestD1Database, type TestD1DatabaseHandle } from "../test/sqliteD1.ts";
import {
  authRateLimits,
  hydrationEntries,
  mealEntries,
  savedFoods,
  userSettings,
} from "./schema.ts";

interface PragmaTableInfoRow {
  cid: number;
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

interface PragmaIndexListRow {
  seq: number;
  name: string;
  unique: number;
  origin: string;
  partial: number;
}

interface PragmaIndexInfoRow {
  seqno: number;
  cid: number;
  name: string | null;
}

interface PragmaForeignKeyRow {
  id: number;
  seq: number;
  table: string;
  from: string;
  to: string | null;
  on_update: string;
  on_delete: string;
  match: string;
}

interface NormalizedColumn {
  name: string;
  type: string;
  notNull: boolean;
  primary: boolean;
  defaultValue: string | null;
}

interface NormalizedIndex {
  name: string;
  unique: boolean;
  columns: string[];
}

interface NormalizedForeignKey {
  columns: string[];
  foreignTable: string;
  foreignColumns: string[];
  onDelete: string;
  onUpdate: string;
}

function normalizeDrizzleDefault(value: unknown): string | null {
  if (value === undefined) {
    return null;
  }
  if (typeof value === "string") {
    return `'${value.replaceAll("'", "''")}'`;
  }
  if (typeof value === "number" || typeof value === "bigint") {
    return String(value);
  }
  if (typeof value === "boolean") {
    return value ? "1" : "0";
  }
  throw new Error(`Unsupported Drizzle default value type: ${typeof value}`);
}

function quoteSqliteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function readIndexColumns(rawDb: DatabaseSync, indexName: string): string[] {
  const rows = rawDb
    .prepare(`PRAGMA index_info(${quoteSqliteIdentifier(indexName)})`)
    .all() as unknown as PragmaIndexInfoRow[];
  return rows
    .toSorted((a, b) => a.seqno - b.seqno)
    .map((row) => {
      if (row.name === null) {
        throw new Error(`Expression index column is not supported in parity check: ${indexName}`);
      }
      return row.name;
    });
}

function serializeNormalized<T>(value: T): string {
  return JSON.stringify(value);
}

/**
 * Verifies exact structural parity between a Drizzle SQLiteTable definition and the live
 * SQLite schema produced by Wrangler migrations/*.sql (table_info, index_list, index_info,
 * and foreign_key_list). Throws a descriptive Error on any mismatch.
 */
function assertTableSchemaParity(rawDb: DatabaseSync, table: SQLiteTable): void {
  const cfg = getTableConfig(table);

  const tableInfo = rawDb
    .prepare(`PRAGMA table_info(${quoteSqliteIdentifier(cfg.name)})`)
    .all() as unknown as PragmaTableInfoRow[];
  if (tableInfo.length === 0) {
    throw new Error(`Table "${cfg.name}" does not exist in migrated SQLite database`);
  }

  // SQLite reports notnull = 0 for INTEGER/TEXT PRIMARY KEY columns declared without an explicit
  // NOT NULL keyword, whereas Drizzle marks .primaryKey() columns as notNull = true.
  // Normalize strictly for pk > 0 so any non-PK NOT NULL mismatch still fails loudly.
  const dbColumns: NormalizedColumn[] = tableInfo.map((col) => ({
    name: col.name,
    type: col.type.toUpperCase(),
    notNull: col.pk > 0 ? true : col.notnull === 1,
    primary: col.pk > 0,
    defaultValue: col.dflt_value,
  }));

  const drizzleColumns: NormalizedColumn[] = cfg.columns.map((col) => ({
    name: col.name,
    type: col.getSQLType().toUpperCase(),
    notNull: col.notNull,
    primary: col.primary,
    defaultValue: col.hasDefault ? normalizeDrizzleDefault(col.default) : null,
  }));

  if (serializeNormalized(dbColumns) !== serializeNormalized(drizzleColumns)) {
    throw new Error(
      `Column parity mismatch for "${cfg.name}":\nSQLite:  ${serializeNormalized(dbColumns)}\nDrizzle: ${serializeNormalized(drizzleColumns)}`,
    );
  }

  const indexList = rawDb
    .prepare(`PRAGMA index_list(${quoteSqliteIdentifier(cfg.name)})`)
    .all() as unknown as PragmaIndexListRow[];

  const dbExplicitIndexes: NormalizedIndex[] = indexList
    .filter((idx) => idx.origin === "c")
    .map((idx) => ({
      name: idx.name,
      unique: Boolean(idx.unique),
      columns: readIndexColumns(rawDb, idx.name),
    }))
    .toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const drizzleExplicitIndexes: NormalizedIndex[] = cfg.indexes
    .map((idx) => ({
      name: idx.config.name,
      unique: Boolean(idx.config.unique),
      columns: idx.config.columns.map((col) => {
        if ("name" in col && typeof col.name === "string") {
          return col.name;
        }
        throw new Error(`Unsupported SQL expression column in index "${idx.config.name}"`);
      }),
    }))
    .toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  if (serializeNormalized(dbExplicitIndexes) !== serializeNormalized(drizzleExplicitIndexes)) {
    throw new Error(
      `Explicit index parity mismatch for "${cfg.name}":\nSQLite:  ${serializeNormalized(dbExplicitIndexes)}\nDrizzle: ${serializeNormalized(drizzleExplicitIndexes)}`,
    );
  }

  const dbUniqueTuples = indexList
    .filter((idx) => idx.origin === "u")
    .map((idx) => serializeNormalized(readIndexColumns(rawDb, idx.name)))
    .toSorted();

  const drizzleUniqueTuples: string[] = [];
  for (const col of cfg.columns) {
    if (col.isUnique) {
      drizzleUniqueTuples.push(serializeNormalized([col.name]));
    }
  }
  for (const constraint of cfg.uniqueConstraints) {
    drizzleUniqueTuples.push(serializeNormalized(constraint.columns.map((col) => col.name)));
  }
  drizzleUniqueTuples.sort();

  if (serializeNormalized(dbUniqueTuples) !== serializeNormalized(drizzleUniqueTuples)) {
    throw new Error(
      `Unique constraint parity mismatch for "${cfg.name}":\nSQLite:  ${serializeNormalized(dbUniqueTuples)}\nDrizzle: ${serializeNormalized(drizzleUniqueTuples)}`,
    );
  }

  const fkRows = rawDb
    .prepare(`PRAGMA foreign_key_list(${quoteSqliteIdentifier(cfg.name)})`)
    .all() as unknown as PragmaForeignKeyRow[];
  const fkGroups = new Map<number, PragmaForeignKeyRow[]>();
  for (const row of fkRows) {
    const group = fkGroups.get(row.id) ?? [];
    group.push(row);
    fkGroups.set(row.id, group);
  }

  const dbForeignKeys: NormalizedForeignKey[] = [...fkGroups.values()]
    .map((group) => {
      const sorted = group.toSorted((a, b) => a.seq - b.seq);
      const first = sorted[0];
      if (!first) {
        throw new Error(`Empty foreign key group encountered for table "${cfg.name}"`);
      }
      return {
        columns: sorted.map((row) => row.from),
        foreignTable: first.table,
        foreignColumns: sorted.map((row) => {
          if (row.to === null) {
            throw new Error(
              `Implicit target column (to IS NULL) in foreign key on "${cfg.name}" is not supported`,
            );
          }
          return row.to;
        }),
        onDelete: first.on_delete.toLowerCase(),
        onUpdate: first.on_update.toLowerCase(),
      };
    })
    .toSorted((a, b) => serializeNormalized(a).localeCompare(serializeNormalized(b)));

  const drizzleForeignKeys: NormalizedForeignKey[] = cfg.foreignKeys
    .map((fk) => {
      const ref = fk.reference();
      return {
        columns: ref.columns.map((col) => col.name),
        foreignTable: getTableConfig(ref.foreignTable).name,
        foreignColumns: ref.foreignColumns.map((col) => col.name),
        onDelete: (fk.onDelete ?? "no action").toLowerCase(),
        onUpdate: (fk.onUpdate ?? "no action").toLowerCase(),
      };
    })
    .toSorted((a, b) => serializeNormalized(a).localeCompare(serializeNormalized(b)));

  if (serializeNormalized(dbForeignKeys) !== serializeNormalized(drizzleForeignKeys)) {
    throw new Error(
      `Foreign key parity mismatch for "${cfg.name}":\nSQLite:  ${serializeNormalized(dbForeignKeys)}\nDrizzle: ${serializeNormalized(drizzleForeignKeys)}`,
    );
  }
}

describe("Drizzle schema parity against migrated SQLite database", () => {
  let handle: TestD1DatabaseHandle;

  beforeEach(() => {
    handle = createTestD1Database();
  });

  afterEach(() => {
    handle.close();
  });

  it("matches exact table set and PRAGMA metadata for all 5 migrated tables", () => {
    const schemaTables = [authRateLimits, hydrationEntries, mealEntries, savedFoods, userSettings];
    const dbTableNames = (
      handle.rawDb
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC",
        )
        .all() as unknown as Array<{ name: string }>
    ).map((row) => row.name);

    expect(dbTableNames).toEqual(
      schemaTables.map((table) => getTableConfig(table).name).toSorted(),
    );

    for (const table of schemaTables) {
      expect(() => assertTableSchemaParity(handle.rawDb, table)).not.toThrow();
    }
  });

  it("detects column, type, non-PK NOT NULL, default, index uniqueness, and UNIQUE drift", () => {
    const renamedCol = sqliteTable("user_settings", {
      id: integer("id").primaryKey(),
      dailyKcalTarget: integer("daily_kcal_goal").notNull().default(2000),
      dailyProteinTargetG: real("daily_protein_target_g").notNull().default(150),
      dailyCarbsTargetG: real("daily_carbs_target_g").notNull().default(220),
      dailyFatTargetG: real("daily_fat_target_g").notNull().default(70),
      dailyWaterTargetMl: integer("daily_water_target_ml").notNull().default(2000),
      timezone: text("timezone").notNull().default("UTC"),
      defaultEstimationMode: text("default_estimation_mode").notNull().default("hybrid"),
      updatedAt: text("updated_at").notNull(),
      enablePublicDatasets: integer("enable_public_datasets").notNull().default(0),
    });
    expect(() => assertTableSchemaParity(handle.rawDb, renamedCol)).toThrow(
      /Column parity mismatch/i,
    );

    const wrongType = sqliteTable("hydration_entries", {
      id: text("id").primaryKey(),
      clientRequestId: text("client_request_id").notNull().unique(),
      entryDate: text("entry_date").notNull(),
      loggedAt: text("logged_at").notNull(),
      amountMl: real("amount_ml").notNull(),
      source: text("source").notNull(),
      createdAt: text("created_at").notNull(),
      updatedAt: text("updated_at").notNull(),
    });
    expect(() => assertTableSchemaParity(handle.rawDb, wrongType)).toThrow(
      /Column parity mismatch/i,
    );

    const wrongDefault = sqliteTable("user_settings", {
      id: integer("id").primaryKey(),
      dailyKcalTarget: integer("daily_kcal_target").notNull().default(1800),
      dailyProteinTargetG: real("daily_protein_target_g").notNull().default(150),
      dailyCarbsTargetG: real("daily_carbs_target_g").notNull().default(220),
      dailyFatTargetG: real("daily_fat_target_g").notNull().default(70),
      dailyWaterTargetMl: integer("daily_water_target_ml").notNull().default(2000),
      timezone: text("timezone").notNull().default("UTC"),
      defaultEstimationMode: text("default_estimation_mode").notNull().default("hybrid"),
      updatedAt: text("updated_at").notNull(),
      enablePublicDatasets: integer("enable_public_datasets").notNull().default(1),
    });
    expect(() => assertTableSchemaParity(handle.rawDb, wrongDefault)).toThrow(
      /Column parity mismatch/i,
    );

    const nonPkNotNullMadeNullable = sqliteTable(
      "meal_entries",
      {
        id: text("id").primaryKey(),
        clientRequestId: text("client_request_id").notNull().unique(),
        entryDate: text("entry_date").notNull(),
        loggedAt: text("logged_at").notNull(),
        mealSlot: text("meal_slot"),
        name: text("name"),
        kcal: integer("kcal").notNull(),
        proteinG: real("protein_g").notNull().default(0),
        carbsG: real("carbs_g").notNull().default(0),
        fatG: real("fat_g").notNull().default(0),
        source: text("source").notNull(),
        assumption: text("assumption"),
        rawInput: text("raw_input"),
        createdAt: text("created_at").notNull(),
        updatedAt: text("updated_at").notNull(),
        savedFoodId: text("saved_food_id").references(() => savedFoods.id, {
          onDelete: "set null",
        }),
        loggedAmount: real("logged_amount"),
        loggedUnit: text("logged_unit"),
      },
      (table) => [
        index("idx_meal_entries_entry_date_logged_at").on(table.entryDate, table.loggedAt),
        index("idx_meal_entries_saved_food_id_logged_at").on(table.savedFoodId, table.loggedAt),
      ],
    );
    expect(() => assertTableSchemaParity(handle.rawDb, nonPkNotNullMadeNullable)).toThrow(
      /Column parity mismatch/i,
    );

    const nonPkNullableMadeNotNull = sqliteTable(
      "meal_entries",
      {
        id: text("id").primaryKey(),
        clientRequestId: text("client_request_id").notNull().unique(),
        entryDate: text("entry_date").notNull(),
        loggedAt: text("logged_at").notNull(),
        mealSlot: text("meal_slot").notNull(),
        name: text("name").notNull(),
        kcal: integer("kcal").notNull(),
        proteinG: real("protein_g").notNull().default(0),
        carbsG: real("carbs_g").notNull().default(0),
        fatG: real("fat_g").notNull().default(0),
        source: text("source").notNull(),
        assumption: text("assumption"),
        rawInput: text("raw_input"),
        createdAt: text("created_at").notNull(),
        updatedAt: text("updated_at").notNull(),
        savedFoodId: text("saved_food_id").references(() => savedFoods.id, {
          onDelete: "set null",
        }),
        loggedAmount: real("logged_amount"),
        loggedUnit: text("logged_unit"),
      },
      (table) => [
        index("idx_meal_entries_entry_date_logged_at").on(table.entryDate, table.loggedAt),
        index("idx_meal_entries_saved_food_id_logged_at").on(table.savedFoodId, table.loggedAt),
      ],
    );
    expect(() => assertTableSchemaParity(handle.rawDb, nonPkNullableMadeNotNull)).toThrow(
      /Column parity mismatch/i,
    );

    const wrongIndexUniqueness = sqliteTable(
      "meal_entries",
      {
        id: text("id").primaryKey(),
        clientRequestId: text("client_request_id").notNull().unique(),
        entryDate: text("entry_date").notNull(),
        loggedAt: text("logged_at").notNull(),
        mealSlot: text("meal_slot"),
        name: text("name").notNull(),
        kcal: integer("kcal").notNull(),
        proteinG: real("protein_g").notNull().default(0),
        carbsG: real("carbs_g").notNull().default(0),
        fatG: real("fat_g").notNull().default(0),
        source: text("source").notNull(),
        assumption: text("assumption"),
        rawInput: text("raw_input"),
        createdAt: text("created_at").notNull(),
        updatedAt: text("updated_at").notNull(),
        savedFoodId: text("saved_food_id").references(() => savedFoods.id, {
          onDelete: "set null",
        }),
        loggedAmount: real("logged_amount"),
        loggedUnit: text("logged_unit"),
      },
      (table) => [
        uniqueIndex("idx_meal_entries_entry_date_logged_at").on(table.entryDate, table.loggedAt),
        index("idx_meal_entries_saved_food_id_logged_at").on(table.savedFoodId, table.loggedAt),
      ],
    );
    expect(() => assertTableSchemaParity(handle.rawDb, wrongIndexUniqueness)).toThrow(
      /Explicit index parity mismatch/i,
    );

    const missingUnique = sqliteTable(
      "hydration_entries",
      {
        id: text("id").primaryKey(),
        clientRequestId: text("client_request_id").notNull(),
        entryDate: text("entry_date").notNull(),
        loggedAt: text("logged_at").notNull(),
        amountMl: integer("amount_ml").notNull(),
        source: text("source").notNull(),
        createdAt: text("created_at").notNull(),
        updatedAt: text("updated_at").notNull(),
      },
      (table) => [
        index("idx_hydration_entries_entry_date_logged_at").on(table.entryDate, table.loggedAt),
      ],
    );
    expect(() => assertTableSchemaParity(handle.rawDb, missingUnique)).toThrow(
      /Unique constraint parity mismatch/i,
    );

    handle.rawDb.exec(`
      CREATE TABLE idx_parity_items (id TEXT PRIMARY KEY, code TEXT NOT NULL);
      CREATE UNIQUE INDEX idx_parity_items_code ON idx_parity_items (code);
    `);
    const nonUniqueOverUniqueIndex = sqliteTable(
      "idx_parity_items",
      {
        id: text("id").primaryKey(),
        code: text("code").notNull(),
      },
      (table) => [index("idx_parity_items_code").on(table.code)],
    );
    expect(() => assertTableSchemaParity(handle.rawDb, nonUniqueOverUniqueIndex)).toThrow(
      /Explicit index parity mismatch/i,
    );
  });

  it("verifies PRAGMA foreign_key_list parity positively and detects FK drift on isolated tables", () => {
    handle.rawDb.exec(`
      CREATE TABLE parity_parents (id TEXT PRIMARY KEY, alt_id TEXT UNIQUE);
      CREATE TABLE parity_other_parents (id TEXT PRIMARY KEY);
      CREATE TABLE parity_children (
        id TEXT PRIMARY KEY,
        parent_id TEXT REFERENCES parity_parents(id) ON DELETE SET NULL
      );
    `);

    const parityParents = sqliteTable("parity_parents", {
      id: text("id").primaryKey(),
      altId: text("alt_id").unique(),
    });
    const parityOtherParents = sqliteTable("parity_other_parents", {
      id: text("id").primaryKey(),
    });

    const matchingChildren = sqliteTable("parity_children", {
      id: text("id").primaryKey(),
      parentId: text("parent_id").references(() => parityParents.id, { onDelete: "set null" }),
    });
    expect(() => assertTableSchemaParity(handle.rawDb, matchingChildren)).not.toThrow();

    const missingFk = sqliteTable("parity_children", {
      id: text("id").primaryKey(),
      parentId: text("parent_id"),
    });
    expect(() => assertTableSchemaParity(handle.rawDb, missingFk)).toThrow(
      /Foreign key parity mismatch/i,
    );

    const wrongOnDeleteCascade = sqliteTable("parity_children", {
      id: text("id").primaryKey(),
      parentId: text("parent_id").references(() => parityParents.id, { onDelete: "cascade" }),
    });
    expect(() => assertTableSchemaParity(handle.rawDb, wrongOnDeleteCascade)).toThrow(
      /Foreign key parity mismatch/i,
    );

    const wrongOnDeleteDefault = sqliteTable("parity_children", {
      id: text("id").primaryKey(),
      parentId: text("parent_id").references(() => parityParents.id),
    });
    expect(() => assertTableSchemaParity(handle.rawDb, wrongOnDeleteDefault)).toThrow(
      /Foreign key parity mismatch/i,
    );

    const wrongTargetColumn = sqliteTable("parity_children", {
      id: text("id").primaryKey(),
      parentId: text("parent_id").references(() => parityParents.altId, { onDelete: "set null" }),
    });
    expect(() => assertTableSchemaParity(handle.rawDb, wrongTargetColumn)).toThrow(
      /Foreign key parity mismatch/i,
    );

    const wrongTargetTable = sqliteTable("parity_children", {
      id: text("id").primaryKey(),
      parentId: text("parent_id").references(() => parityOtherParents.id, {
        onDelete: "set null",
      }),
    });
    expect(() => assertTableSchemaParity(handle.rawDb, wrongTargetTable)).toThrow(
      /Foreign key parity mismatch/i,
    );
  });

  it("detects FK drift on migrated meal_entries -> saved_foods and enforces S2 PRAGMA hardening", () => {
    const mealMissingFk = sqliteTable(
      "meal_entries",
      {
        id: text("id").primaryKey(),
        clientRequestId: text("client_request_id").notNull().unique(),
        entryDate: text("entry_date").notNull(),
        loggedAt: text("logged_at").notNull(),
        mealSlot: text("meal_slot"),
        name: text("name").notNull(),
        kcal: integer("kcal").notNull(),
        proteinG: real("protein_g").notNull().default(0),
        carbsG: real("carbs_g").notNull().default(0),
        fatG: real("fat_g").notNull().default(0),
        source: text("source").notNull(),
        assumption: text("assumption"),
        rawInput: text("raw_input"),
        createdAt: text("created_at").notNull(),
        updatedAt: text("updated_at").notNull(),
        savedFoodId: text("saved_food_id"),
        loggedAmount: real("logged_amount"),
        loggedUnit: text("logged_unit"),
      },
      (table) => [
        index("idx_meal_entries_entry_date_logged_at").on(table.entryDate, table.loggedAt),
        index("idx_meal_entries_saved_food_id_logged_at").on(table.savedFoodId, table.loggedAt),
      ],
    );
    expect(() => assertTableSchemaParity(handle.rawDb, mealMissingFk)).toThrow(
      /Foreign key parity mismatch/i,
    );

    const mealCascadeFk = sqliteTable(
      "meal_entries",
      {
        id: text("id").primaryKey(),
        clientRequestId: text("client_request_id").notNull().unique(),
        entryDate: text("entry_date").notNull(),
        loggedAt: text("logged_at").notNull(),
        mealSlot: text("meal_slot"),
        name: text("name").notNull(),
        kcal: integer("kcal").notNull(),
        proteinG: real("protein_g").notNull().default(0),
        carbsG: real("carbs_g").notNull().default(0),
        fatG: real("fat_g").notNull().default(0),
        source: text("source").notNull(),
        assumption: text("assumption"),
        rawInput: text("raw_input"),
        createdAt: text("created_at").notNull(),
        updatedAt: text("updated_at").notNull(),
        savedFoodId: text("saved_food_id").references(() => savedFoods.id, {
          onDelete: "cascade",
        }),
        loggedAmount: real("logged_amount"),
        loggedUnit: text("logged_unit"),
      },
      (table) => [
        index("idx_meal_entries_entry_date_logged_at").on(table.entryDate, table.loggedAt),
        index("idx_meal_entries_saved_food_id_logged_at").on(table.savedFoodId, table.loggedAt),
      ],
    );
    expect(() => assertTableSchemaParity(handle.rawDb, mealCascadeFk)).toThrow(
      /Foreign key parity mismatch/i,
    );

    handle.rawDb.exec(`
      CREATE TABLE "quoted""table" (id TEXT PRIMARY KEY);
      CREATE TABLE implicit_fk_child (
        id TEXT PRIMARY KEY,
        parent_id TEXT REFERENCES parity_parents
      );
    `);
    const quotedTable = sqliteTable('quoted"table', {
      id: text("id").primaryKey(),
    });
    expect(() => assertTableSchemaParity(handle.rawDb, quotedTable)).not.toThrow();

    const implicitFkChild = sqliteTable("implicit_fk_child", {
      id: text("id").primaryKey(),
      parentId: text("parent_id"),
    });
    expect(() => assertTableSchemaParity(handle.rawDb, implicitFkChild)).toThrow(
      /Implicit target column/i,
    );
  });
});
