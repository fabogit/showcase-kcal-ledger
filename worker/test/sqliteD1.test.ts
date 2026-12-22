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
});
