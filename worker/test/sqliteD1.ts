import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

const MIGRATION_PATH = resolve(process.cwd(), "migrations/0001_init.sql");

function createMeta(changes = 0, lastRowId = 0): D1Meta & Record<string, unknown> {
  return {
    duration: 0,
    size_after: 0,
    rows_read: 0,
    rows_written: changes,
    last_row_id: lastRowId,
    changed_db: changes > 0,
    changes,
  };
}

function toSqlInputValues(values: unknown[]): SQLInputValue[] {
  return values.map((value) => {
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "bigint" ||
      value instanceof Uint8Array
    ) {
      return value;
    }
    if (typeof value === "boolean") {
      return value ? 1 : 0;
    }
    if (value === undefined) {
      return null;
    }
    throw new TypeError(`Unsupported SQL parameter type: ${typeof value}`);
  });
}

function normalizeRows<T>(rows: Record<string, unknown>[]): T[] {
  return rows.map((row) => ({ ...row }) as T);
}

class SqliteD1PreparedStatement implements D1PreparedStatement {
  readonly #db: DatabaseSync;
  readonly #query: string;
  readonly #params: SQLInputValue[];

  constructor(db: DatabaseSync, query: string, params: SQLInputValue[] = []) {
    this.#db = db;
    this.#query = query;
    this.#params = params;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new SqliteD1PreparedStatement(this.#db, this.#query, toSqlInputValues(values));
  }

  async first<T = unknown>(colName: string): Promise<T | null>;
  async first<T = Record<string, unknown>>(): Promise<T | null>;
  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const stmt = this.#db.prepare(this.#query);
    const row = stmt.get(...this.#params) as Record<string, unknown> | undefined;
    if (!row) {
      return null;
    }
    const normalized = { ...row };
    if (colName !== undefined) {
      return (colName in normalized ? normalized[colName] : null) as T | null;
    }
    return normalized as T;
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.executeSync<T>();
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.executeSync<T>();
  }

  async raw<T = unknown[]>(options: { columnNames: true }): Promise<[string[], ...T[]]>;
  async raw<T = unknown[]>(options?: { columnNames?: false }): Promise<T[]>;
  async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<[string[], ...T[]] | T[]> {
    const stmt = this.#db.prepare(this.#query);
    const rows = stmt.all(...this.#params) as Record<string, unknown>[];
    const columns = stmt.columns().map((col) => col.name);
    const values = rows.map((row) => columns.map((col) => row[col]) as T);
    if (options?.columnNames) {
      return [columns, ...values];
    }
    return values;
  }

  executeSync<T = Record<string, unknown>>(): D1Result<T> {
    const stmt = this.#db.prepare(this.#query);
    if (stmt.columns().length > 0) {
      const rows = stmt.all(...this.#params) as Record<string, unknown>[];
      return {
        success: true,
        meta: createMeta(0, 0),
        results: normalizeRows<T>(rows),
      };
    }
    const result = stmt.run(...this.#params);
    return {
      success: true,
      meta: createMeta(Number(result.changes), Number(result.lastInsertRowid)),
      results: [],
    };
  }
}

class SqliteD1Session implements D1DatabaseSession {
  readonly #db: SqliteD1Database;

  constructor(db: SqliteD1Database) {
    this.#db = db;
  }

  prepare(query: string): D1PreparedStatement {
    return this.#db.prepare(query);
  }

  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    return this.#db.batch<T>(statements);
  }

  getBookmark(): D1SessionBookmark | null {
    return null;
  }
}

class SqliteD1Database implements D1Database {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  prepare(query: string): D1PreparedStatement {
    return new SqliteD1PreparedStatement(this.#db, query);
  }

  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    const results: D1Result<T>[] = [];
    this.#db.exec("BEGIN");
    try {
      for (const statement of statements) {
        if (!(statement instanceof SqliteD1PreparedStatement)) {
          throw new TypeError("Expected statement created by SqliteD1Database.prepare()");
        }
        results.push(statement.executeSync<T>());
      }
      this.#db.exec("COMMIT");
      return results;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  async exec(query: string): Promise<D1ExecResult> {
    this.#db.exec(query);
    return { count: 1, duration: 0 };
  }

  withSession(): D1DatabaseSession {
    return new SqliteD1Session(this);
  }

  async dump(): Promise<ArrayBuffer> {
    return new ArrayBuffer(0);
  }
}

export interface TestD1DatabaseHandle {
  db: D1Database;
  rawDb: DatabaseSync;
  close: () => void;
}

/**
 * Creates an in-memory SQLite-backed D1Database initialized with migrations/0001_init.sql.
 */
export function createTestD1Database(): TestD1DatabaseHandle {
  const rawDb = new DatabaseSync(":memory:");
  const schemaSql = readFileSync(MIGRATION_PATH, "utf8");
  rawDb.exec(schemaSql);
  return {
    db: new SqliteD1Database(rawDb),
    rawDb,
    close: () => {
      rawDb.close();
    },
  };
}

/**
 * Creates a broken D1Database stub that throws on queries to verify fail-closed 503 handling.
 */
export function createFailingD1Database(message = "D1 unavailable"): D1Database {
  const failingStatement: D1PreparedStatement = {
    bind() {
      return failingStatement;
    },
    async first() {
      throw new Error(message);
    },
    async run() {
      throw new Error(message);
    },
    async all() {
      throw new Error(message);
    },
    async raw() {
      throw new Error(message);
    },
  };

  return {
    prepare() {
      return failingStatement;
    },
    async batch() {
      throw new Error(message);
    },
    async exec() {
      throw new Error(message);
    },
    withSession() {
      return {
        prepare: () => failingStatement,
        batch: async () => {
          throw new Error(message);
        },
        getBookmark: () => null,
      };
    },
    async dump() {
      throw new Error(message);
    },
  };
}
