import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { createTestD1Database, type TestD1DatabaseHandle } from "./sqliteD1.ts";

describe("createTestD1Database multi-migration and RETURNING metadata seam", () => {
  let handle: TestD1DatabaseHandle;

  beforeEach(() => {
    handle = createTestD1Database();
  });

  afterEach(() => {
    handle.close();
  });

  it("applies all migrations/*.sql in deterministic ASCII lexicographical order", async () => {
    const tablesResult = await handle.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC",
      )
      .all<{ name: string }>();

    expect(tablesResult.results.map((row) => row.name)).toEqual([
      "auth_rate_limits",
      "hydration_entries",
      "meal_entries",
      "saved_foods",
      "user_settings",
    ]);

    const indexesResult = await handle.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'meal_entries' AND name NOT LIKE 'sqlite_%'",
      )
      .all<{ name: string }>();

    expect(indexesResult.results.map((row) => row.name)).toContain(
      "idx_meal_entries_entry_date_logged_at",
    );
    expect(indexesResult.results.map((row) => row.name)).toContain(
      "idx_meal_entries_saved_food_id_logged_at",
    );

    const fkList = await handle.db
      .prepare("PRAGMA foreign_key_list(meal_entries)")
      .all<{ table: string; from: string; to: string; on_delete: string }>();
    expect(fkList.results).toEqual([
      expect.objectContaining({
        table: "saved_foods",
        from: "saved_food_id",
        to: "id",
        on_delete: "SET NULL",
      }),
    ]);

    const hydrationIndexesResult = await handle.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'hydration_entries' AND name NOT LIKE 'sqlite_%'",
      )
      .all<{ name: string }>();

    expect(hydrationIndexesResult.results.map((row) => row.name)).toContain(
      "idx_hydration_entries_entry_date_logged_at",
    );
  });

  it("enforces hydration_entries CHECK constraints including typeof(amount_ml) = 'integer' and UNIQUE client_request_id", async () => {
    const insertSql = `INSERT INTO hydration_entries (
      id, client_request_id, entry_date, logged_at, amount_ml, source, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;

    await handle.db
      .prepare(insertSql)
      .bind(
        "hyd-1",
        "req-hyd-1",
        "2026-06-15",
        "2026-06-15T08:00:00.000Z",
        250,
        "quick_add",
        "2026-06-15T08:00:00.000Z",
        "2026-06-15T08:00:00.000Z",
      )
      .run();

    const invalidCases: Array<[string, string, string, string, unknown, string, string, string]> = [
      [
        "hyd-zero",
        "req-zero",
        "2026-06-15",
        "2026-06-15T08:00:00.000Z",
        0,
        "manual",
        "2026-06-15T08:00:00.000Z",
        "2026-06-15T08:00:00.000Z",
      ],
      [
        "hyd-neg",
        "req-neg",
        "2026-06-15",
        "2026-06-15T08:00:00.000Z",
        -1,
        "manual",
        "2026-06-15T08:00:00.000Z",
        "2026-06-15T08:00:00.000Z",
      ],
      [
        "hyd-over",
        "req-over",
        "2026-06-15",
        "2026-06-15T08:00:00.000Z",
        10001,
        "manual",
        "2026-06-15T08:00:00.000Z",
        "2026-06-15T08:00:00.000Z",
      ],
      [
        "hyd-float",
        "req-float",
        "2026-06-15",
        "2026-06-15T08:00:00.000Z",
        250.5,
        "manual",
        "2026-06-15T08:00:00.000Z",
        "2026-06-15T08:00:00.000Z",
      ],
      [
        "hyd-src",
        "req-src",
        "2026-06-15",
        "2026-06-15T08:00:00.000Z",
        250,
        "ai",
        "2026-06-15T08:00:00.000Z",
        "2026-06-15T08:00:00.000Z",
      ],
      [
        "hyd-date",
        "req-date",
        "2026/06/15",
        "2026-06-15T08:00:00.000Z",
        250,
        "manual",
        "2026-06-15T08:00:00.000Z",
        "2026-06-15T08:00:00.000Z",
      ],
      [
        "hyd-updated",
        "req-updated",
        "2026-06-15",
        "2026-06-15T08:00:00.000Z",
        250,
        "manual",
        "2026-06-15T08:00:00.000Z",
        "",
      ],
      [
        "hyd-dup-req",
        "req-hyd-1",
        "2026-06-15",
        "2026-06-15T08:05:00.000Z",
        500,
        "quick_add",
        "2026-06-15T08:05:00.000Z",
        "2026-06-15T08:05:00.000Z",
      ],
    ];

    for (const params of invalidCases) {
      await expect(
        handle.db
          .prepare(insertSql)
          .bind(...params)
          .run(),
        `expected rejection for ${params[0]}`,
      ).rejects.toThrow(/CONSTRAINT/i);
    }
  });

  it("enforces PRAGMA foreign_keys = ON and cascades ON DELETE SET NULL", async () => {
    const fk = await handle.db.prepare("PRAGMA foreign_keys").first<{ foreign_keys: number }>();
    expect(fk).toEqual({ foreign_keys: 1 });

    await handle.db.exec(
      `CREATE TABLE test_parents (id TEXT PRIMARY KEY);
       CREATE TABLE test_children (
         id TEXT PRIMARY KEY,
         parent_id TEXT REFERENCES test_parents(id) ON DELETE SET NULL
       );`,
    );

    await handle.db.prepare("INSERT INTO test_parents (id) VALUES (?)").bind("p1").run();
    await handle.db
      .prepare("INSERT INTO test_children (id, parent_id) VALUES (?, ?), (?, ?)")
      .bind("c1", "p1", "c2", "p1")
      .run();

    await expect(
      handle.db
        .prepare("INSERT INTO test_children (id, parent_id) VALUES (?, ?)")
        .bind("c3", "missing")
        .run(),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/i);

    const deleted = await handle.db
      .prepare("DELETE FROM test_parents WHERE id = ? RETURNING id")
      .bind("p1")
      .all<{ id: string }>();

    expect(deleted.results).toEqual([{ id: "p1" }]);
    expect(deleted.meta.changes).toBe(1);
    expect(deleted.meta.rows_written).toBe(3);
    expect(deleted.meta.changed_db).toBe(true);
    expect(deleted.meta.rows_read).toBe(1);

    const children = await handle.db
      .prepare("SELECT id, parent_id FROM test_children ORDER BY id ASC")
      .all<{ id: string; parent_id: string | null }>();

    expect(children.results).toEqual([
      { id: "c1", parent_id: null },
      { id: "c2", parent_id: null },
    ]);
    expect(children.meta.changes).toBe(0);
    expect(children.meta.rows_written).toBe(0);
    expect(children.meta.changed_db).toBe(false);
    expect(children.meta.rows_read).toBe(2);
  });

  it("reports accurate meta.changes and changed_db for INSERT/UPDATE/DELETE RETURNING, DO NOTHING, and SELECT after INSERT", async () => {
    await handle.db.exec("CREATE TABLE test_items (id TEXT PRIMARY KEY, val INTEGER NOT NULL);");

    const inserted = await handle.db
      .prepare("INSERT INTO test_items (id, val) VALUES (?, ?) RETURNING id, val")
      .bind("item-1", 10)
      .run<{ id: string; val: number }>();

    expect(inserted.results).toEqual([{ id: "item-1", val: 10 }]);
    expect(inserted.meta.changes).toBe(1);
    expect(inserted.meta.rows_written).toBe(1);
    expect(inserted.meta.changed_db).toBe(true);
    expect(inserted.meta.rows_read).toBe(1);
    expect(inserted.meta.last_row_id).toBeGreaterThan(0);

    // SELECT immediately after INSERT must NOT inherit prior changes().
    const selected = await handle.db
      .prepare("SELECT id, val FROM test_items WHERE id = ?")
      .bind("item-1")
      .all<{ id: string; val: number }>();

    expect(selected.results).toEqual([{ id: "item-1", val: 10 }]);
    expect(selected.meta.changes).toBe(0);
    expect(selected.meta.rows_written).toBe(0);
    expect(selected.meta.changed_db).toBe(false);
    expect(selected.meta.rows_read).toBe(1);

    const conflict = await handle.db
      .prepare(
        "INSERT INTO test_items (id, val) VALUES (?, ?) ON CONFLICT(id) DO NOTHING RETURNING id, val",
      )
      .bind("item-1", 99)
      .run<{ id: string; val: number }>();

    expect(conflict.results).toEqual([]);
    expect(conflict.meta.changes).toBe(0);
    expect(conflict.meta.rows_written).toBe(0);
    expect(conflict.meta.changed_db).toBe(false);

    const updatedHit = await handle.db
      .prepare("UPDATE test_items SET val = ? WHERE id = ? RETURNING id, val")
      .bind(25, "item-1")
      .run<{ id: string; val: number }>();

    expect(updatedHit.results).toEqual([{ id: "item-1", val: 25 }]);
    expect(updatedHit.meta.changes).toBe(1);
    expect(updatedHit.meta.rows_written).toBe(1);
    expect(updatedHit.meta.changed_db).toBe(true);

    const updatedMiss = await handle.db
      .prepare("UPDATE test_items SET val = ? WHERE id = ? RETURNING id, val")
      .bind(50, "missing")
      .run<{ id: string; val: number }>();

    expect(updatedMiss.results).toEqual([]);
    expect(updatedMiss.meta.changes).toBe(0);
    expect(updatedMiss.meta.rows_written).toBe(0);
    expect(updatedMiss.meta.changed_db).toBe(false);

    const batchResults = await handle.db.batch([
      handle.db
        .prepare("INSERT INTO test_items (id, val) VALUES (?, ?) RETURNING id")
        .bind("item-2", 5),
      handle.db.prepare("DELETE FROM test_items WHERE id = ? RETURNING id").bind("missing"),
    ]);

    expect(batchResults[0]?.meta.changes).toBe(1);
    expect(batchResults[0]?.meta.changed_db).toBe(true);
    expect(batchResults[1]?.meta.changes).toBe(0);
    expect(batchResults[1]?.meta.changed_db).toBe(false);
  });

  it("rolls back the entire batch when a later statement fails a constraint", async () => {
    await handle.db.exec(
      "CREATE TABLE test_tx (id TEXT PRIMARY KEY, val INTEGER NOT NULL CHECK (val >= 0));",
    );

    await expect(
      handle.db.batch([
        handle.db.prepare("INSERT INTO test_tx (id, val) VALUES (?, ?)").bind("row-1", 10),
        handle.db.prepare("INSERT INTO test_tx (id, val) VALUES (?, ?)").bind("row-2", -1),
      ]),
    ).rejects.toThrow(/CHECK constraint failed/i);

    const remaining = await handle.db
      .prepare("SELECT id, val FROM test_tx")
      .all<{ id: string; val: number }>();
    expect(remaining.results).toEqual([]);
  });

  it("reports accurate rows_written including FK cascade updates on non-RETURNING stmt.run()", async () => {
    await handle.db.exec(
      `CREATE TABLE test_run_parents (id TEXT PRIMARY KEY);
       CREATE TABLE test_run_children (
         id TEXT PRIMARY KEY,
         parent_id TEXT REFERENCES test_run_parents(id) ON DELETE SET NULL
       );`,
    );

    await handle.db.prepare("INSERT INTO test_run_parents (id) VALUES (?)").bind("p1").run();
    await handle.db
      .prepare("INSERT INTO test_run_children (id, parent_id) VALUES (?, ?), (?, ?)")
      .bind("c1", "p1", "c2", "p1")
      .run();

    const deleted = await handle.db
      .prepare("DELETE FROM test_run_parents WHERE id = ?")
      .bind("p1")
      .run();

    expect(deleted.results).toEqual([]);
    expect(deleted.meta.changes).toBe(1);
    expect(deleted.meta.rows_written).toBe(3);
    expect(deleted.meta.changed_db).toBe(true);
  });

  it("uses true array-mode extraction in raw() for duplicate-column SELECT/JOIN projections and 0-row sets", async () => {
    await handle.db.exec(`
      CREATE TABLE raw_left (id TEXT PRIMARY KEY, val TEXT NOT NULL);
      CREATE TABLE raw_right (id TEXT PRIMARY KEY, left_id TEXT NOT NULL, val TEXT);
    `);
    await handle.db
      .prepare("INSERT INTO raw_left (id, val) VALUES (?, ?)")
      .bind("l1", "left")
      .run();
    await handle.db
      .prepare("INSERT INTO raw_right (id, left_id, val) VALUES (?, ?, ?)")
      .bind("r1", "l1", null)
      .run();

    const literalDup = await handle.db
      .prepare("SELECT 1 AS id, 2 AS id, NULL AS note")
      .raw<[number, number, string | null]>();
    expect(literalDup).toEqual([[1, 2, null]]);

    const literalDupCols = await handle.db
      .prepare("SELECT 1 AS id, 2 AS id, NULL AS note")
      .raw<[number, number, string | null]>({ columnNames: true });
    expect(literalDupCols).toEqual([
      ["id", "id", "note"],
      [1, 2, null],
    ]);

    const joinDup = await handle.db
      .prepare(
        "SELECT l.id, r.id, l.val, r.val FROM raw_left l JOIN raw_right r ON r.left_id = l.id",
      )
      .raw<[string, string, string, string | null]>();
    expect(joinDup).toEqual([["l1", "r1", "left", null]]);

    const joinDupCols = await handle.db
      .prepare(
        "SELECT l.id, r.id, l.val, r.val FROM raw_left l JOIN raw_right r ON r.left_id = l.id",
      )
      .raw<[string, string, string, string | null]>({ columnNames: true });
    expect(joinDupCols).toEqual([
      ["id", "id", "val", "val"],
      ["l1", "r1", "left", null],
    ]);

    const emptyRows = await handle.db
      .prepare("SELECT id, val FROM raw_left WHERE id = ?")
      .bind("missing")
      .raw();
    expect(emptyRows).toEqual([]);

    const emptyWithCols = await handle.db
      .prepare("SELECT id, val FROM raw_left WHERE id = ?")
      .bind("missing")
      .raw({ columnNames: true });
    expect(emptyWithCols).toEqual([["id", "val"]]);
  });

  it("enforces saved_foods CHECK constraints including 1A-ii atomic default-serving rule and meal_entries linking", async () => {
    const insertSavedFood = `INSERT INTO saved_foods (
      id, name, normalized_name, reference_amount, reference_unit,
      default_serving_amount, default_serving_label,
      kcal, protein_g, carbs_g, fat_g, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

    // Valid 'g' food with both default serving fields set, and valid 'serving' food with label only.
    await handle.db
      .prepare(insertSavedFood)
      .bind(
        "sf-egg",
        "Large Egg",
        "large egg",
        100,
        "g",
        55,
        "large egg",
        143,
        12.6,
        0.7,
        9.5,
        "2026-06-15T08:00:00.000Z",
        "2026-06-15T08:00:00.000Z",
      )
      .run();
    await handle.db
      .prepare(insertSavedFood)
      .bind(
        "sf-soup",
        "Soup Bowl",
        "soup bowl",
        1,
        "serving",
        null,
        "1 bowl",
        220,
        8,
        24,
        10,
        "2026-06-15T08:00:00.000Z",
        "2026-06-15T08:00:00.000Z",
      )
      .run();

    const invalidSavedFoods: Array<[string, unknown[]]> = [
      [
        "zero reference_amount",
        [
          "sf-bad-1",
          "Bad",
          "bad-1",
          0,
          "g",
          null,
          null,
          100,
          0,
          0,
          0,
          "2026-06-15T08:00:00.000Z",
          "2026-06-15T08:00:00.000Z",
        ],
      ],
      [
        "reference_amount > 100000",
        [
          "sf-bad-2",
          "Bad",
          "bad-2",
          100001,
          "g",
          null,
          null,
          100,
          0,
          0,
          0,
          "2026-06-15T08:00:00.000Z",
          "2026-06-15T08:00:00.000Z",
        ],
      ],
      [
        "invalid reference_unit",
        [
          "sf-bad-3",
          "Bad",
          "bad-3",
          100,
          "oz",
          null,
          null,
          100,
          0,
          0,
          0,
          "2026-06-15T08:00:00.000Z",
          "2026-06-15T08:00:00.000Z",
        ],
      ],
      [
        "empty normalized_name",
        [
          "sf-bad-4",
          "Bad",
          "",
          100,
          "g",
          null,
          null,
          100,
          0,
          0,
          0,
          "2026-06-15T08:00:00.000Z",
          "2026-06-15T08:00:00.000Z",
        ],
      ],
      [
        "duplicate normalized_name",
        [
          "sf-bad-5",
          "Large Egg Duplicate",
          "large egg",
          100,
          "g",
          null,
          null,
          100,
          0,
          0,
          0,
          "2026-06-15T08:00:00.000Z",
          "2026-06-15T08:00:00.000Z",
        ],
      ],
      [
        "fractional kcal",
        [
          "sf-bad-6",
          "Bad",
          "bad-6",
          100,
          "g",
          null,
          null,
          100.5,
          0,
          0,
          0,
          "2026-06-15T08:00:00.000Z",
          "2026-06-15T08:00:00.000Z",
        ],
      ],
      [
        "negative macro",
        [
          "sf-bad-7",
          "Bad",
          "bad-7",
          100,
          "g",
          null,
          null,
          100,
          -1,
          0,
          0,
          "2026-06-15T08:00:00.000Z",
          "2026-06-15T08:00:00.000Z",
        ],
      ],
      [
        "empty updated_at",
        [
          "sf-bad-8",
          "Bad",
          "bad-8",
          100,
          "g",
          null,
          null,
          100,
          0,
          0,
          0,
          "2026-06-15T08:00:00.000Z",
          "",
        ],
      ],
      [
        "1A-ii: g with label and null amount",
        [
          "sf-bad-9",
          "Bad",
          "bad-9",
          100,
          "g",
          null,
          "1 scoop",
          100,
          0,
          0,
          0,
          "2026-06-15T08:00:00.000Z",
          "2026-06-15T08:00:00.000Z",
        ],
      ],
      [
        "1A-ii: ml with label and null amount",
        [
          "sf-bad-10",
          "Bad",
          "bad-10",
          100,
          "ml",
          null,
          "1 cup",
          100,
          0,
          0,
          0,
          "2026-06-15T08:00:00.000Z",
          "2026-06-15T08:00:00.000Z",
        ],
      ],
    ];

    for (const [label, params] of invalidSavedFoods) {
      await expect(
        handle.db
          .prepare(insertSavedFood)
          .bind(...params)
          .run(),
        `expected rejection for ${label}`,
      ).rejects.toThrow(/CONSTRAINT/i);
    }

    // 1A-ii enforced on partial UPDATEs as well.
    await expect(
      handle.db
        .prepare("UPDATE saved_foods SET default_serving_amount = NULL WHERE id = ?")
        .bind("sf-egg")
        .run(),
    ).rejects.toThrow(/CHECK constraint failed/i);
    await expect(
      handle.db
        .prepare("UPDATE saved_foods SET reference_unit = 'g' WHERE id = ?")
        .bind("sf-soup")
        .run(),
    ).rejects.toThrow(/CHECK constraint failed/i);

    const insertMeal = `INSERT INTO meal_entries (
      id, client_request_id, entry_date, logged_at, meal_slot, name,
      kcal, protein_g, carbs_g, fat_g, source, assumption, raw_input,
      created_at, updated_at, saved_food_id, logged_amount, logged_unit
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

    await expect(
      handle.db
        .prepare(insertMeal)
        .bind(
          "m-bad-fk",
          "req-fk",
          "2026-06-15",
          "2026-06-15T09:00:00.000Z",
          "breakfast",
          "Eggs",
          157,
          13.9,
          0.8,
          10.5,
          "saved_food",
          null,
          null,
          "2026-06-15T09:00:00.000Z",
          "2026-06-15T09:00:00.000Z",
          "nonexistent-sf",
          110,
          "g",
        )
        .run(),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/i);

    await expect(
      handle.db
        .prepare(insertMeal)
        .bind(
          "m-bad-amt",
          "req-amt",
          "2026-06-15",
          "2026-06-15T09:00:00.000Z",
          "breakfast",
          "Eggs",
          157,
          13.9,
          0.8,
          10.5,
          "saved_food",
          null,
          null,
          "2026-06-15T09:00:00.000Z",
          "2026-06-15T09:00:00.000Z",
          "sf-egg",
          0,
          "g",
        )
        .run(),
    ).rejects.toThrow(/CHECK constraint failed/i);

    await expect(
      handle.db
        .prepare(insertMeal)
        .bind(
          "m-half-null",
          "req-half",
          "2026-06-15",
          "2026-06-15T09:00:00.000Z",
          "breakfast",
          "Eggs",
          157,
          13.9,
          0.8,
          10.5,
          "saved_food",
          null,
          null,
          "2026-06-15T09:00:00.000Z",
          "2026-06-15T09:00:00.000Z",
          "sf-egg",
          110,
          null,
        )
        .run(),
    ).rejects.toThrow(/CHECK constraint failed/i);

    // Valid linked row survives ON DELETE SET NULL with snapshot columns intact.
    await handle.db
      .prepare(insertMeal)
      .bind(
        "m-linked",
        "req-linked",
        "2026-06-15",
        "2026-06-15T09:00:00.000Z",
        "breakfast",
        "Large Egg",
        157,
        13.9,
        0.8,
        10.5,
        "saved_food",
        "2 × large egg (110 g)",
        null,
        "2026-06-15T09:00:00.000Z",
        "2026-06-15T09:00:00.000Z",
        "sf-egg",
        110,
        "g",
      )
      .run();

    await handle.db.prepare("DELETE FROM saved_foods WHERE id = ?").bind("sf-egg").run();

    const afterDelete = await handle.db
      .prepare(
        "SELECT name, kcal, protein_g, carbs_g, fat_g, saved_food_id, logged_amount, logged_unit FROM meal_entries WHERE id = ?",
      )
      .bind("m-linked")
      .first<Record<string, unknown>>();
    expect(afterDelete).toEqual({
      name: "Large Egg",
      kcal: 157,
      protein_g: 13.9,
      carbs_g: 0.8,
      fat_g: 10.5,
      saved_food_id: null,
      logged_amount: 110,
      logged_unit: "g",
    });
  });

  it("migrates legacy pre-0004 meal_entries rows with NULL linking columns", () => {
    const legacyDb = new DatabaseSync(":memory:");
    try {
      legacyDb.exec("PRAGMA foreign_keys = ON;");
      const migrationsDir = resolve(process.cwd(), "migrations");
      for (const file of ["0001_init.sql", "0002_meal_entries.sql", "0003_hydration_entries.sql"]) {
        legacyDb.exec(readFileSync(resolve(migrationsDir, file), "utf8"));
      }
      legacyDb
        .prepare(
          `INSERT INTO meal_entries (
            id, client_request_id, entry_date, logged_at, meal_slot, name,
            kcal, protein_g, carbs_g, fat_g, source, assumption, raw_input, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "legacy-1",
          "req-legacy-1",
          "2026-06-14",
          "2026-06-14T12:00:00.000Z",
          "lunch",
          "Legacy Meal",
          400,
          30,
          40,
          12,
          "user",
          null,
          null,
          "2026-06-14T12:00:00.000Z",
          "2026-06-14T12:00:00.000Z",
        );

      legacyDb.exec(readFileSync(resolve(migrationsDir, "0004_saved_foods.sql"), "utf8"));
      const row = legacyDb
        .prepare(
          "SELECT id, name, kcal, saved_food_id, logged_amount, logged_unit FROM meal_entries WHERE id = ?",
        )
        .get("legacy-1");
      expect(row).toEqual({
        id: "legacy-1",
        name: "Legacy Meal",
        kcal: 400,
        saved_food_id: null,
        logged_amount: null,
        logged_unit: null,
      });

      legacyDb
        .prepare(
          `INSERT INTO user_settings (
             id, daily_kcal_target, daily_protein_target_g, daily_carbs_target_g,
             daily_fat_target_g, daily_water_target_ml, timezone,
             default_estimation_mode, updated_at
           ) VALUES (1, 2000, 150, 220, 70, 2000, 'UTC', 'hybrid', '2026-06-14T12:00:00.000Z')`,
        )
        .run();

      legacyDb.exec(
        readFileSync(resolve(migrationsDir, "0005_public_datasets_setting.sql"), "utf8"),
      );
      const settingsRow = legacyDb
        .prepare("SELECT enable_public_datasets FROM user_settings WHERE id = 1")
        .get() as { enable_public_datasets: number };
      expect(settingsRow.enable_public_datasets).toBe(0);
    } finally {
      legacyDb.close();
    }
  });

  it("enforces CHECK constraints on user_settings.enable_public_datasets (integer 0 or 1 only)", async () => {
    const insertSql = `INSERT INTO user_settings (
      id, daily_kcal_target, daily_protein_target_g, daily_carbs_target_g,
      daily_fat_target_g, daily_water_target_ml, timezone,
      default_estimation_mode, updated_at, enable_public_datasets
    ) VALUES (1, 2000, 150, 220, 70, 2000, 'UTC', 'hybrid', '2026-06-15T12:00:00.000Z', ?)`;

    for (const invalid of [2, -1, 0.5, "true", "1.5"]) {
      await expect(
        handle.db.prepare(insertSql).bind(invalid).run(),
        `expected invalid enable_public_datasets=${String(invalid)} to fail CHECK`,
      ).rejects.toThrow(/CHECK constraint failed/i);
    }
    await expect(handle.db.prepare(insertSql).bind(null).run()).rejects.toThrow(
      /NOT NULL constraint failed/i,
    );

    // Note: in non-STRICT SQLite tables, INTEGER column affinity coerces numeric text '1'
    // to integer 1 before evaluating typeof(...) = 'integer'.
    await handle.db.prepare(insertSql).bind("1").run();
    const stored = await handle.db
      .prepare(
        "SELECT enable_public_datasets, typeof(enable_public_datasets) AS col_type FROM user_settings WHERE id = 1",
      )
      .first<{ enable_public_datasets: number; col_type: string }>();
    expect(stored).toEqual({ enable_public_datasets: 1, col_type: "integer" });
  });
});
