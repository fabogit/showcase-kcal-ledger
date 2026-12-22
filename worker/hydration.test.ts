import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { DailySnapshot } from "../shared/diary.ts";
import type { HydrationEntry } from "../shared/hydration.ts";
import { hashPassphrase } from "./auth/crypto.ts";
import { SESSION_COOKIE_NAME } from "./auth/session.ts";
import type { AppBindings } from "./env.ts";
import { createHydrationEntry, updateHydrationEntry } from "./hydration.ts";
import { createApp } from "./index.ts";
import {
  createFailingD1Database,
  createTestD1Database,
  type TestD1DatabaseHandle,
} from "./test/sqliteD1.ts";

const OWNER_PASSPHRASE = "correct-horse-battery-staple-99";
const SESSION_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const BASE_URL = "https://kcal-ledger.example.workers.dev";

function extractCookieValue(setCookieHeader: string | null, name: string): string | null {
  if (!setCookieHeader) {
    return null;
  }
  const match = new RegExp(`(?:^|,\\s*)${name}=([^;]+)`).exec(setCookieHeader);
  return match ? match[1] : null;
}

describe("Worker hydration HTTP boundary seam", () => {
  let dbHandle: TestD1DatabaseHandle;
  let passphraseHash: string;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    dbHandle = createTestD1Database();
    passphraseHash = await hashPassphrase(OWNER_PASSPHRASE);
    app = createApp();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    dbHandle.close();
  });

  function createEnv(overrides: Partial<AppBindings> = {}): AppBindings {
    return {
      DB: dbHandle.db,
      OWNER_PASSPHRASE_HASH: passphraseHash,
      SESSION_SECRET,
      ...overrides,
    };
  }

  async function loginAndGetCookie(): Promise<string> {
    const res = await app.fetch(
      new Request(`${BASE_URL}/api/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE_URL,
          "CF-Connecting-IP": "198.51.100.10",
        },
        body: JSON.stringify({ passphrase: OWNER_PASSPHRASE }),
      }),
      createEnv(),
    );
    expect(res.status).toBe(200);
    const cookieVal = extractCookieValue(res.headers.get("Set-Cookie"), SESSION_COOKIE_NAME);
    if (!cookieVal) {
      throw new Error("Expected session cookie");
    }
    return cookieVal;
  }

  function authedRequest(
    path: string,
    cookieVal: string,
    init: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
    } = {},
  ): Request {
    const method = init.method ?? "GET";
    const headers: Record<string, string> = {
      Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}`,
      ...(method === "GET" ? {} : { "Content-Type": "application/json", Origin: BASE_URL }),
      ...init.headers,
    };
    return new Request(`${BASE_URL}${path}`, {
      method,
      headers,
      ...(init.body !== undefined ? { body: init.body } : {}),
    });
  }

  it("enforces auth (401/503), CSRF (403), Content-Type (415), 4 KiB limit (413), and no-store on hydration routes", async () => {
    const cookieVal = await loginAndGetCookie();
    const unconfiguredEnv = createEnv({ OWNER_PASSPHRASE_HASH: "", SESSION_SECRET: "" });
    const oversizedBody = JSON.stringify({
      clientRequestId: "11111111-1111-4111-8111-111111111111",
      entryDate: "2026-06-15",
      amountMl: 250,
      padding: "x".repeat(5000),
    });

    for (const [method, path] of [
      ["POST", "/api/hydration"],
      ["PATCH", "/api/hydration/hyd-1"],
      ["DELETE", "/api/hydration/hyd-1"],
    ] as const) {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Origin: BASE_URL,
      };

      // Unauthenticated oversized request must return 401 before body buffering (413).
      const unauthRes = await app.fetch(
        new Request(`${BASE_URL}${path}`, { method, headers, body: oversizedBody }),
        createEnv(),
      );
      expect(unauthRes.status).toBe(401);
      expect(unauthRes.headers.get("Cache-Control")).toBe("no-store");

      const unconfRes = await app.fetch(
        new Request(`${BASE_URL}${path}`, { method, headers }),
        unconfiguredEnv,
      );
      expect(unconfRes.status).toBe(503);
      expect(unconfRes.headers.get("Cache-Control")).toBe("no-store");

      const csrfRes = await app.fetch(
        new Request(`${BASE_URL}${path}`, {
          method,
          headers: {
            Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}`,
            "Content-Type": "application/json",
            Origin: "https://evil.example",
          },
        }),
        createEnv(),
      );
      expect(csrfRes.status).toBe(403);
      expect(csrfRes.headers.get("Cache-Control")).toBe("no-store");

      const ctRes = await app.fetch(
        new Request(`${BASE_URL}${path}`, {
          method,
          headers: {
            Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}`,
            "Content-Type": "text/plain",
            Origin: BASE_URL,
          },
        }),
        createEnv(),
      );
      expect(ctRes.status).toBe(415);
      expect(ctRes.headers.get("Cache-Control")).toBe("no-store");

      const bigRes = await app.fetch(
        authedRequest(path, cookieVal, { method, body: oversizedBody }),
        createEnv(),
      );
      expect(bigRes.status).toBe(413);
      expect(bigRes.headers.get("Cache-Control")).toBe("no-store");
    }
  });

  it("enforces atomic transparent idempotency on POST /api/hydration (201, 200 retry, concurrent Promise.all, 400 validation)", async () => {
    const cookieVal = await loginAndGetCookie();

    const firstRes = await app.fetch(
      authedRequest("/api/hydration", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          clientRequestId: "  11111111-1111-4111-8111-111111111111  ",
          entryDate: "2026-06-15",
          loggedAt: "2026-06-15T08:00:00Z",
          amountMl: 250,
          source: "quick_add",
        }),
      }),
      createEnv(),
    );
    expect(firstRes.status).toBe(201);
    expect(firstRes.headers.get("Cache-Control")).toBe("no-store");
    const created = (await firstRes.json()) as HydrationEntry;
    expect(created).toMatchObject({
      clientRequestId: "11111111-1111-4111-8111-111111111111",
      entryDate: "2026-06-15",
      loggedAt: "2026-06-15T08:00:00.000Z",
      amountMl: 250,
      source: "quick_add",
    });
    expect(created.updatedAt).toBe(created.createdAt);

    // Sequential retry returns 200 with exact existing row.
    const retryRes = await app.fetch(
      authedRequest("/api/hydration", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          clientRequestId: "11111111-1111-4111-8111-111111111111",
          entryDate: "2026-06-15",
          amountMl: 500,
          source: "manual",
        }),
      }),
      createEnv(),
    );
    expect(retryRes.status).toBe(200);
    await expect(retryRes.json()).resolves.toEqual(created);

    // Concurrent duplicate retries produce zero 500s and exactly 1 row.
    const concurrentResponses = await Promise.all(
      Array.from({ length: 4 }, () =>
        Promise.resolve(
          app.fetch(
            authedRequest("/api/hydration", cookieVal, {
              method: "POST",
              body: JSON.stringify({
                clientRequestId: "22222222-2222-4222-8222-222222222222",
                entryDate: "2026-06-15",
                amountMl: 500,
                source: "estimated",
              }),
            }),
            createEnv(),
          ),
        ),
      ),
    );
    const statuses = concurrentResponses.map((r) => r.status).sort((a, b) => a - b);
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 200)).toHaveLength(3);
    const concurrentBodies = (await Promise.all(
      concurrentResponses.map((r) => r.json()),
    )) as HydrationEntry[];
    expect(new Set(concurrentBodies.map((b) => b.id)).size).toBe(1);

    const countRow = await dbHandle.db
      .prepare("SELECT COUNT(*) AS count FROM hydration_entries")
      .first<{ count: number }>();
    expect(countRow?.count).toBe(2);

    // Invalid payloads return 400 with fieldErrors.
    const badJsonRes = await app.fetch(
      authedRequest("/api/hydration", cookieVal, {
        method: "POST",
        body: "{not-json",
      }),
      createEnv(),
    );
    expect(badJsonRes.status).toBe(400);

    const badPayloadRes = await app.fetch(
      authedRequest("/api/hydration", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          clientRequestId: "33333333-3333-4333-8333-333333333333",
          entryDate: "2026-02-31",
          amountMl: 0,
        }),
      }),
      createEnv(),
    );
    expect(badPayloadRes.status).toBe(400);
    await expect(badPayloadRes.json()).resolves.toMatchObject({
      fieldErrors: {
        entryDate: expect.any(String),
        amountMl: expect.any(String),
      },
    });
  });

  it("wires ordered hydration_entries and deterministic totalWaterMl into GET /api/diary", async () => {
    const cookieVal = await loginAndGetCookie();

    // Insert with non-canonical Z timestamp vs .500Z and identical timestamp tie-break by id.
    const postRes = await app.fetch(
      authedRequest("/api/hydration", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          clientRequestId: "req-later",
          entryDate: "2026-06-15",
          loggedAt: "2026-06-15T08:00:00.500Z",
          amountMl: 500,
          source: "manual",
        }),
      }),
      createEnv(),
    );
    expect(postRes.status).toBe(201);

    const postEarlyRes = await app.fetch(
      authedRequest("/api/hydration", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          clientRequestId: "req-early-z",
          entryDate: "2026-06-15",
          loggedAt: "2026-06-15T08:00:00Z",
          amountMl: 250,
          source: "quick_add",
        }),
      }),
      createEnv(),
    );
    expect(postEarlyRes.status).toBe(201);

    // Direct SQL insert for identical logged_at + created_at tie-break by id ASC.
    const insertSql = `INSERT INTO hydration_entries (
      id, client_request_id, entry_date, logged_at, amount_ml, source, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
    await dbHandle.db
      .prepare(insertSql)
      .bind(
        "tie-b",
        "req-tie-b",
        "2026-06-15",
        "2026-06-15T10:00:00.000Z",
        100,
        "manual",
        "2026-06-15T10:00:00.000Z",
        "2026-06-15T10:00:00.000Z",
      )
      .run();
    await dbHandle.db
      .prepare(insertSql)
      .bind(
        "tie-a",
        "req-tie-a",
        "2026-06-15",
        "2026-06-15T10:00:00.000Z",
        200,
        "manual",
        "2026-06-15T10:00:00.000Z",
        "2026-06-15T10:00:00.000Z",
      )
      .run();

    const mealRes = await app.fetch(
      authedRequest("/api/meals", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          clientRequestId: "meal-req-1",
          entryDate: "2026-06-15",
          name: "Tea",
          kcal: 10,
          proteinG: 0,
          carbsG: 2,
          fatG: 0,
        }),
      }),
      createEnv(),
    );
    expect(mealRes.status).toBe(201);

    const diaryRes = await app.fetch(
      authedRequest("/api/diary?date=2026-06-15", cookieVal),
      createEnv(),
    );
    expect(diaryRes.status).toBe(200);
    expect(diaryRes.headers.get("Cache-Control")).toBe("no-store");

    const snapshot = (await diaryRes.json()) as DailySnapshot;
    expect(snapshot.meals).toHaveLength(1);
    expect(snapshot.hydration.map((h) => h.amountMl)).toEqual([250, 500, 200, 100]);
    expect(snapshot.hydration.slice(2).map((h) => h.id)).toEqual(["tie-a", "tie-b"]);
    expect(snapshot.summary.totalKcal).toBe(10);
    expect(snapshot.summary.totalWaterMl).toBe(1050);
  });

  it("updates in place on PATCH (preserving id and untouched loggedAt), moves across dates, and deletes with bodiless JSON header", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-15T08:00:00.000Z"));
    const cookieVal = await loginAndGetCookie();

    const createRes = await app.fetch(
      authedRequest("/api/hydration", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          clientRequestId: "hyd-patch-1",
          entryDate: "2026-06-15",
          loggedAt: "2026-06-15T07:30:00.000Z",
          amountMl: 250,
          source: "quick_add",
        }),
      }),
      createEnv(),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as HydrationEntry;

    // Advance time to confirm updatedAt moves while createdAt, id, and loggedAt stay unchanged.
    vi.setSystemTime(new Date("2026-06-15T09:00:00.000Z"));
    const patchRes = await app.fetch(
      authedRequest(`/api/hydration/${created.id}`, cookieVal, {
        method: "PATCH",
        body: JSON.stringify({ amountMl: 400 }),
      }),
      createEnv(),
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as HydrationEntry;
    expect(patched).toEqual({
      ...created,
      amountMl: 400,
      updatedAt: "2026-06-15T09:00:00.000Z",
    });

    // Reject empty {} and immutable keys on PATCH.
    for (const invalidPatch of [
      {},
      { id: "new-id" },
      { clientRequestId: "new-req" },
      { source: "manual" },
      { createdAt: "2026-06-15T00:00:00.000Z" },
      { updatedAt: "2026-06-15T00:00:00.000Z" },
    ]) {
      const badRes = await app.fetch(
        authedRequest(`/api/hydration/${created.id}`, cookieVal, {
          method: "PATCH",
          body: JSON.stringify(invalidPatch),
        }),
        createEnv(),
      );
      expect(badRes.status).toBe(400);
    }

    // Move across dates and canonicalize updated loggedAt.
    const moveRes = await app.fetch(
      authedRequest(`/api/hydration/${created.id}`, cookieVal, {
        method: "PATCH",
        body: JSON.stringify({
          entryDate: "2026-06-16",
          loggedAt: "2026-06-16T06:00:00Z",
        }),
      }),
      createEnv(),
    );
    expect(moveRes.status).toBe(200);
    const moved = (await moveRes.json()) as HydrationEntry;
    expect(moved.entryDate).toBe("2026-06-16");
    expect(moved.loggedAt).toBe("2026-06-16T06:00:00.000Z");

    const day15 = (await (
      await app.fetch(authedRequest("/api/diary?date=2026-06-15", cookieVal), createEnv())
    ).json()) as DailySnapshot;
    const day16 = (await (
      await app.fetch(authedRequest("/api/diary?date=2026-06-16", cookieVal), createEnv())
    ).json()) as DailySnapshot;
    expect(day15.summary.totalWaterMl).toBe(0);
    expect(day16.summary.totalWaterMl).toBe(400);

    // Unknown ID returns 404; invalid ID returns 400.
    expect(
      (
        await app.fetch(
          authedRequest("/api/hydration/missing-id", cookieVal, {
            method: "PATCH",
            body: JSON.stringify({ amountMl: 300 }),
          }),
          createEnv(),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await app.fetch(
          authedRequest("/api/hydration/%20%20", cookieVal, {
            method: "PATCH",
            body: JSON.stringify({ amountMl: 300 }),
          }),
          createEnv(),
        )
      ).status,
    ).toBe(400);

    // Bodiless DELETE with Content-Type: application/json returns 200 { ok: true, id }.
    const delRes = await app.fetch(
      authedRequest(`/api/hydration/${created.id}`, cookieVal, { method: "DELETE" }),
      createEnv(),
    );
    expect(delRes.status).toBe(200);
    expect(delRes.headers.get("Cache-Control")).toBe("no-store");
    await expect(delRes.json()).resolves.toEqual({ ok: true, id: created.id });

    const day16AfterDelete = (await (
      await app.fetch(authedRequest("/api/diary?date=2026-06-16", cookieVal), createEnv())
    ).json()) as DailySnapshot;
    expect(day16AfterDelete.hydration).toEqual([]);
    expect(day16AfterDelete.summary.totalWaterMl).toBe(0);

    // Repeat DELETE returns 404.
    const repeatDelRes = await app.fetch(
      authedRequest(`/api/hydration/${created.id}`, cookieVal, { method: "DELETE" }),
      createEnv(),
    );
    expect(repeatDelRes.status).toBe(404);
    expect(
      (
        await app.fetch(
          authedRequest("/api/hydration/%20%20", cookieVal, { method: "DELETE" }),
          createEnv(),
        )
      ).status,
    ).toBe(400);
  });

  it("fails closed (500) on corrupted hydration_entries rows and broken D1 without silent coercion or leaks", async () => {
    const cookieVal = await loginAndGetCookie();

    dbHandle.rawDb
      .prepare(
        `INSERT INTO hydration_entries (
           id, client_request_id, entry_date, logged_at, amount_ml, source, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "corrupt-hyd-1",
        "req-corrupt-hyd-1",
        "2026-06-20",
        "not-an-iso-timestamp",
        250,
        "quick_add",
        "2026-06-20T12:00:00.000Z",
        "2026-06-20T12:00:00.000Z",
      );

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const corruptRes = await app.fetch(
      authedRequest("/api/diary?date=2026-06-20", cookieVal),
      createEnv(),
    );
    expect(corruptRes.status).toBe(500);
    expect(corruptRes.headers.get("Cache-Control")).toBe("no-store");
    await expect(corruptRes.json()).resolves.toEqual({ error: "Internal server error" });
    expect(errorSpy).toHaveBeenCalled();
    expect(JSON.stringify(errorSpy.mock.calls)).toContain("hydration_entry_corrupted_row");

    const failingRes = await app.fetch(
      authedRequest("/api/hydration", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          clientRequestId: "fail-req-1",
          entryDate: "2026-06-20",
          amountMl: 250,
        }),
      }),
      createEnv({ DB: createFailingD1Database("SQLITE_BUSY secret path") }),
    );
    expect(failingRes.status).toBe(500);
    const failingText = await failingRes.text();
    expect(JSON.parse(failingText)).toEqual({ error: "Internal server error" });
    expect(failingText).not.toContain("SQLITE_BUSY");
  });

  it("returns 409 Conflict when an idempotent hydration retry conflicts and the row is deleted before follow-up SELECT", async () => {
    const cookieVal = await loginAndGetCookie();

    let rawCalls = 0;
    async function raceRaw<T = unknown[]>(options: {
      columnNames: true;
    }): Promise<[string[], ...T[]]>;
    async function raceRaw<T = unknown[]>(options?: { columnNames?: false }): Promise<T[]>;
    async function raceRaw<T = unknown[]>(options?: {
      columnNames?: boolean;
    }): Promise<[string[], ...T[]] | T[]> {
      rawCalls += 1;
      if (options?.columnNames) {
        return [[]];
      }
      return [];
    }

    const nullFirstStatement: D1PreparedStatement = {
      bind() {
        return nullFirstStatement;
      },
      async first() {
        return null;
      },
      async run() {
        return {
          success: true,
          meta: {
            duration: 0,
            size_after: 0,
            rows_read: 0,
            rows_written: 0,
            last_row_id: 0,
            changed_db: false,
            changes: 0,
          },
          results: [],
        };
      },
      async all() {
        return {
          success: true,
          meta: {
            duration: 0,
            size_after: 0,
            rows_read: 0,
            rows_written: 0,
            last_row_id: 0,
            changed_db: false,
            changes: 0,
          },
          results: [],
        };
      },
      raw: raceRaw,
    };

    const raceDb: D1Database = {
      prepare() {
        return nullFirstStatement;
      },
      async batch() {
        return [];
      },
      async exec() {
        return { count: 0, duration: 0 };
      },
      withSession() {
        return {
          prepare: () => nullFirstStatement,
          batch: async () => [],
          getBookmark: () => null,
        };
      },
      async dump() {
        return new ArrayBuffer(0);
      },
    };

    const res = await app.fetch(
      authedRequest("/api/hydration", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          clientRequestId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          entryDate: "2026-06-15",
          amountMl: 250,
          source: "quick_add",
        }),
      }),
      createEnv({ DB: raceDb }),
    );
    expect(res.status).toBe(409);
    expect(rawCalls).toBe(2);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    await expect(res.json()).resolves.toEqual({
      error: "Hydration entry was deleted concurrently during retry.",
    });
  });

  it("handles direct empty or all-undefined updateHydrationEntry calls without throwing No values to set", async () => {
    const created = await createHydrationEntry(
      dbHandle.db,
      {
        clientRequestId: "56565656-5656-4565-8565-565656565656",
        entryDate: "2026-06-15",
        loggedAt: "2026-06-15T08:00:00.000Z",
        amountMl: 350,
        source: "manual",
      },
      "2026-06-15T08:00:00.000Z",
    );
    if ("conflictDeleted" in created) {
      throw new Error("Expected created hydration entry");
    }

    const emptyUpdated = await updateHydrationEntry(
      dbHandle.db,
      created.hydration.id,
      {},
      "2026-06-15T09:00:00.000Z",
    );
    expect(emptyUpdated).toEqual({
      ...created.hydration,
      updatedAt: "2026-06-15T09:00:00.000Z",
    });

    const undefinedUpdated = await updateHydrationEntry(
      dbHandle.db,
      created.hydration.id,
      { amountMl: undefined, entryDate: undefined, loggedAt: undefined },
      "2026-06-15T10:00:00.000Z",
    );
    expect(undefinedUpdated).toEqual({
      ...created.hydration,
      updatedAt: "2026-06-15T10:00:00.000Z",
    });
  });
});
