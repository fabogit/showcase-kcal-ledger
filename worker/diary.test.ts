import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { MealEntry } from "../shared/diary.ts";
import { hashPassphrase } from "./auth/crypto.ts";
import { SESSION_COOKIE_NAME } from "./auth/session.ts";
import { createMealEntry, updateMealEntry } from "./diary.ts";
import type { AppBindings } from "./env.ts";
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

describe("Worker diary and manual meals HTTP boundary seam", () => {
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

  it("enforces auth (401/503), CSRF (403), Content-Type (415), and no-store on all diary and meal routes", async () => {
    const cookieVal = await loginAndGetCookie();
    const unconfiguredEnv = createEnv({ OWNER_PASSPHRASE_HASH: "", SESSION_SECRET: "" });

    for (const [method, path] of [
      ["GET", "/api/diary"],
      ["POST", "/api/meals"],
      ["PATCH", "/api/meals/meal-1"],
      ["DELETE", "/api/meals/meal-1"],
    ] as const) {
      const headers: Record<string, string> =
        method === "GET" ? {} : { "Content-Type": "application/json", Origin: BASE_URL };

      const unauthRes = await app.fetch(
        new Request(`${BASE_URL}${path}`, { method, headers }),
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
    }

    for (const [method, path] of [
      ["POST", "/api/meals"],
      ["PATCH", "/api/meals/meal-1"],
      ["DELETE", "/api/meals/meal-1"],
    ] as const) {
      const csrfRes = await app.fetch(
        authedRequest(path, cookieVal, {
          method,
          headers: { Origin: "https://evil.example" },
          body: method === "DELETE" ? undefined : "{}",
        }),
        createEnv(),
      );
      expect(csrfRes.status).toBe(403);
      expect(csrfRes.headers.get("Cache-Control")).toBe("no-store");

      const nonJsonRes = await app.fetch(
        authedRequest(path, cookieVal, {
          method,
          headers: { "Content-Type": "text/plain" },
          body: method === "DELETE" ? undefined : "{}",
        }),
        createEnv(),
      );
      expect(nonJsonRes.status).toBe(415);
      expect(nonJsonRes.headers.get("Cache-Control")).toBe("no-store");
    }
  });

  it("enforces 8 KiB mealBodyLimit on POST/PATCH and 4 KiB jsonBodyLimit on DELETE", async () => {
    const cookieVal = await loginAndGetCookie();

    // Valid UTF-8 payload between 4 KiB and 8 KiB (multibyte characters).
    const midPayload = JSON.stringify({
      clientRequestId: "11111111-1111-4111-8111-111111111111",
      entryDate: "2026-06-15",
      name: "中".repeat(200), // 600 UTF-8 bytes, 200 JS length
      kcal: 500,
      proteinG: 20,
      carbsG: 60,
      fatG: 18,
      assumption: "中".repeat(500), // 1500 UTF-8 bytes, 500 JS length
      rawInput: "中".repeat(1000), // 3000 UTF-8 bytes, 1000 JS length
    });
    expect(new TextEncoder().encode(midPayload).byteLength).toBeGreaterThan(4096);
    expect(new TextEncoder().encode(midPayload).byteLength).toBeLessThanOrEqual(8192);

    const acceptedLarge = await app.fetch(
      authedRequest("/api/meals", cookieVal, { method: "POST", body: midPayload }),
      createEnv(),
    );
    expect(acceptedLarge.status).toBe(201);

    const tooLargePost = await app.fetch(
      authedRequest("/api/meals", cookieVal, {
        method: "POST",
        body: JSON.stringify({ name: "a".repeat(9000) }),
      }),
      createEnv(),
    );
    expect(tooLargePost.status).toBe(413);
    expect(tooLargePost.headers.get("Cache-Control")).toBe("no-store");

    const tooLargePatch = await app.fetch(
      authedRequest("/api/meals/meal-1", cookieVal, {
        method: "PATCH",
        body: JSON.stringify({ name: "a".repeat(9000) }),
      }),
      createEnv(),
    );
    expect(tooLargePatch.status).toBe(413);

    const tooLargeDelete = await app.fetch(
      authedRequest("/api/meals/meal-1", cookieVal, {
        method: "DELETE",
        body: JSON.stringify({ pad: "a".repeat(5000) }),
      }),
      createEnv(),
    );
    expect(tooLargeDelete.status).toBe(413);
  });

  it("defaults omitted GET /api/diary ?date to today in Owner settings.timezone and rejects empty/impossible dates", async () => {
    // 2026-06-15 22:30 UTC is 2026-06-16 00:30 in Europe/Rome (CEST).
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-15T22:30:00.000Z"));

    const cookieVal = await loginAndGetCookie();

    // Save Europe/Rome timezone.
    const saveSettings = await app.fetch(
      authedRequest("/api/settings", cookieVal, {
        method: "PUT",
        body: JSON.stringify({
          dailyKcalTarget: 2200,
          dailyProteinTargetG: 160,
          dailyCarbsTargetG: 240,
          dailyFatTargetG: 75,
          dailyWaterTargetMl: 2500,
          timezone: "Europe/Rome",
          defaultEstimationMode: "hybrid",
          enablePublicDatasets: false,
        }),
      }),
      createEnv(),
    );
    expect(saveSettings.status).toBe(200);

    const diaryRes = await app.fetch(authedRequest("/api/diary", cookieVal), createEnv());
    expect(diaryRes.status).toBe(200);
    expect(diaryRes.headers.get("Cache-Control")).toBe("no-store");
    const diaryBody = (await diaryRes.json()) as {
      date: string;
      meals: MealEntry[];
      hydration: unknown[];
      settings: { timezone: string; dailyKcalTarget: number };
      summary: { entryDate: string; totalWaterMl: number; kcalTarget: number };
    };
    expect(diaryBody.date).toBe("2026-06-16");
    expect(diaryBody.meals).toEqual([]);
    expect(diaryBody.hydration).toEqual([]);
    expect(diaryBody.settings.timezone).toBe("Europe/Rome");
    expect(diaryBody.summary.entryDate).toBe("2026-06-16");
    expect(diaryBody.summary.totalWaterMl).toBe(0);
    expect(diaryBody.summary.kcalTarget).toBe(2200);

    const emptyDateRes = await app.fetch(authedRequest("/api/diary?date=", cookieVal), createEnv());
    expect(emptyDateRes.status).toBe(400);

    const impossibleDateRes = await app.fetch(
      authedRequest("/api/diary?date=2026-02-31", cookieVal),
      createEnv(),
    );
    expect(impossibleDateRes.status).toBe(400);
  });

  it("handles POST /api/meals idempotency (201/200), concurrent retries, alcohol/fiber warnings, PATCH moves, and bodiless DELETE", async () => {
    const cookieVal = await loginAndGetCookie();

    const mealPayload = {
      clientRequestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      entryDate: "2026-06-15",
      loggedAt: "2026-06-15T08:00:00.000Z",
      mealSlot: "breakfast",
      name: "Oatmeal",
      kcal: 350,
      proteinG: 14.2,
      carbsG: 56.3,
      fatG: 7.1,
    };

    const firstRes = await app.fetch(
      authedRequest("/api/meals", cookieVal, {
        method: "POST",
        body: JSON.stringify(mealPayload),
      }),
      createEnv(),
    );
    expect(firstRes.status).toBe(201);
    const created = (await firstRes.json()) as MealEntry;
    expect(created.source).toBe("user");
    expect(created.mealSlot).toBe("breakfast");
    expect(created.clientRequestId).toBe(mealPayload.clientRequestId);

    // Duplicate retry (even with different payload per 2A-i) returns 200 with existing row.
    const retryRes = await app.fetch(
      authedRequest("/api/meals", cookieVal, {
        method: "POST",
        body: JSON.stringify({ ...mealPayload, name: "Different Name", kcal: 999 }),
      }),
      createEnv(),
    );
    expect(retryRes.status).toBe(200);
    await expect(retryRes.json()).resolves.toEqual(created);

    // Concurrent duplicate retries produce zero 500s and exactly 1 row.
    const concurrentPayload = {
      clientRequestId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      entryDate: "2026-06-15",
      loggedAt: "2026-06-15T12:30:00.000Z",
      mealSlot: "lunch",
      name: "Dry red wine",
      kcal: 125,
      proteinG: 0.1,
      carbsG: 3.8,
      fatG: 0,
    };
    const [r1, r2] = await Promise.all([
      app.fetch(
        authedRequest("/api/meals", cookieVal, {
          method: "POST",
          body: JSON.stringify(concurrentPayload),
        }),
        createEnv(),
      ),
      app.fetch(
        authedRequest("/api/meals", cookieVal, {
          method: "POST",
          body: JSON.stringify(concurrentPayload),
        }),
        createEnv(),
      ),
    ]);
    expect([r1.status, r2.status].sort((a, b) => a - b)).toEqual([200, 201]);
    const wine1 = (await r1.json()) as MealEntry;
    const wine2 = (await r2.json()) as MealEntry;
    expect(wine1.id).toBe(wine2.id);

    const day15 = await app.fetch(
      authedRequest("/api/diary?date=2026-06-15", cookieVal),
      createEnv(),
    );
    const day15Body = (await day15.json()) as {
      meals: MealEntry[];
      summary: { totalKcal: number; totalProteinG: number; totalCarbsG: number; totalFatG: number };
    };
    expect(day15Body.meals.map((m) => m.id)).toEqual([created.id, wine1.id]);
    expect(day15Body.summary.totalKcal).toBe(475);
    expect(day15Body.summary.totalProteinG).toBe(14.3);
    expect(day15Body.summary.totalCarbsG).toBe(60.1);
    expect(day15Body.summary.totalFatG).toBe(7.1);

    // PATCH invalid id, empty body, and immutable keys -> 400; missing -> 404.
    const badPatchId = await app.fetch(
      authedRequest("/api/meals/bad%20id", cookieVal, {
        method: "PATCH",
        body: JSON.stringify({ kcal: 100 }),
      }),
      createEnv(),
    );
    expect(badPatchId.status).toBe(400);

    const emptyPatch = await app.fetch(
      authedRequest(`/api/meals/${created.id}`, cookieVal, { method: "PATCH", body: "{}" }),
      createEnv(),
    );
    expect(emptyPatch.status).toBe(400);

    const immutablePatch = await app.fetch(
      authedRequest(`/api/meals/${created.id}`, cookieVal, {
        method: "PATCH",
        body: JSON.stringify({ source: "estimated" }),
      }),
      createEnv(),
    );
    expect(immutablePatch.status).toBe(400);

    const missingPatch = await app.fetch(
      authedRequest("/api/meals/does-not-exist", cookieVal, {
        method: "PATCH",
        body: JSON.stringify({ kcal: 100 }),
      }),
      createEnv(),
    );
    expect(missingPatch.status).toBe(404);

    // PATCH moves entry to another Diary Day and clears mealSlot to null.
    const movedRes = await app.fetch(
      authedRequest(`/api/meals/${created.id}`, cookieVal, {
        method: "PATCH",
        body: JSON.stringify({
          entryDate: "2026-06-14",
          mealSlot: null,
          kcal: 400,
        }),
      }),
      createEnv(),
    );
    expect(movedRes.status).toBe(200);
    const moved = (await movedRes.json()) as MealEntry;
    expect(moved.entryDate).toBe("2026-06-14");
    expect(moved.mealSlot).toBeNull();
    expect(moved.kcal).toBe(400);
    expect(moved.clientRequestId).toBe(created.clientRequestId);
    expect(moved.createdAt).toBe(created.createdAt);

    // Verify 2026-06-15 now has only wine (125 kcal) and 2026-06-14 has oatmeal (400 kcal).
    const day15AfterMove = (await (
      await app.fetch(authedRequest("/api/diary?date=2026-06-15", cookieVal), createEnv())
    ).json()) as { meals: MealEntry[]; summary: { totalKcal: number } };
    expect(day15AfterMove.meals).toHaveLength(1);
    expect(day15AfterMove.summary.totalKcal).toBe(125);

    const day14AfterMove = (await (
      await app.fetch(authedRequest("/api/diary?date=2026-06-14", cookieVal), createEnv())
    ).json()) as { meals: MealEntry[]; summary: { totalKcal: number } };
    expect(day14AfterMove.meals.map((m) => m.id)).toEqual([created.id]);
    expect(day14AfterMove.summary.totalKcal).toBe(400);

    // Retry with original clientRequestId after PATCH still returns 200 with updated persisted row.
    const retryAfterPatch = await app.fetch(
      authedRequest("/api/meals", cookieVal, {
        method: "POST",
        body: JSON.stringify(mealPayload),
      }),
      createEnv(),
    );
    expect(retryAfterPatch.status).toBe(200);
    await expect(retryAfterPatch.json()).resolves.toEqual(moved);

    // Bodiless DELETE with Content-Type: application/json succeeds (200 { ok: true, id }).
    const badDeleteId = await app.fetch(
      authedRequest("/api/meals/bad%20id", cookieVal, { method: "DELETE" }),
      createEnv(),
    );
    expect(badDeleteId.status).toBe(400);

    const delRes = await app.fetch(
      authedRequest(`/api/meals/${wine1.id}`, cookieVal, { method: "DELETE" }),
      createEnv(),
    );
    expect(delRes.status).toBe(200);
    await expect(delRes.json()).resolves.toEqual({ ok: true, id: wine1.id });

    const delAgain = await app.fetch(
      authedRequest(`/api/meals/${wine1.id}`, cookieVal, { method: "DELETE" }),
      createEnv(),
    );
    expect(delAgain.status).toBe(404);

    const day15AfterDelete = (await (
      await app.fetch(authedRequest("/api/diary?date=2026-06-15", cookieVal), createEnv())
    ).json()) as { meals: MealEntry[]; summary: { totalKcal: number } };
    expect(day15AfterDelete.meals).toEqual([]);
    expect(day15AfterDelete.summary.totalKcal).toBe(0);
  });

  it("returns generic 500 on malformed JSON validation errors (400), corrupted meal rows, and failing D1", async () => {
    const cookieVal = await loginAndGetCookie();

    const malformedJson = await app.fetch(
      authedRequest("/api/meals", cookieVal, { method: "POST", body: "{not-json" }),
      createEnv(),
    );
    expect(malformedJson.status).toBe(400);

    const invalidCreate = await app.fetch(
      authedRequest("/api/meals", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          clientRequestId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          entryDate: "2026-02-31",
          name: "   ",
          kcal: 10.5,
          proteinG: 0,
          carbsG: 0,
          fatG: 0,
        }),
      }),
      createEnv(),
    );
    expect(invalidCreate.status).toBe(400);
    const errBody = (await invalidCreate.json()) as {
      error: string;
      fieldErrors?: Record<string, string>;
    };
    expect(errBody.fieldErrors?.entryDate).toBeTruthy();
    expect(errBody.fieldErrors?.name).toBeTruthy();
    expect(errBody.fieldErrors?.kcal).toBeTruthy();

    // Insert corrupted meal row directly via SQL (non-ISO logged_at).
    dbHandle.rawDb
      .prepare(
        `INSERT INTO meal_entries (
           id, client_request_id, entry_date, logged_at, meal_slot, name,
           kcal, protein_g, carbs_g, fat_g, source, assumption, raw_input, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "corrupt-1",
        "req-corrupt-1",
        "2026-06-20",
        "not-an-iso-timestamp",
        "lunch",
        "SecretMealName",
        300,
        10,
        20,
        5,
        "user",
        null,
        null,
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
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain("SecretMealName");

    const failingRes = await app.fetch(
      authedRequest("/api/diary?date=2026-06-20", cookieVal),
      createEnv({ DB: createFailingD1Database("SQLITE_BUSY secret path") }),
    );
    expect(failingRes.status).toBe(500);
    expect(failingRes.headers.get("Cache-Control")).toBe("no-store");
    const failingText = await failingRes.text();
    expect(JSON.parse(failingText)).toEqual({ error: "Internal server error" });
    expect(failingText).not.toContain("SQLITE_BUSY");
  });

  it("returns 409 Conflict when an idempotent retry conflicts and the row is deleted before follow-up SELECT", async () => {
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
      authedRequest("/api/meals", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          clientRequestId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          entryDate: "2026-06-15",
          name: "Race meal",
          kcal: 200,
          proteinG: 10,
          carbsG: 20,
          fatG: 8,
        }),
      }),
      createEnv({ DB: raceDb }),
    );
    expect(res.status).toBe(409);
    expect(rawCalls).toBe(2);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    await expect(res.json()).resolves.toEqual({
      error: "Meal entry was deleted concurrently during retry.",
    });
  });

  it("clears nullable mealSlot and assumption with explicit null while skipping undefined on PATCH", async () => {
    const cookieVal = await loginAndGetCookie();
    const createRes = await app.fetch(
      authedRequest("/api/meals", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          clientRequestId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
          entryDate: "2026-06-15",
          loggedAt: "2026-06-15T12:00:00.000Z",
          mealSlot: "lunch",
          name: "Chicken salad",
          kcal: 420,
          proteinG: 35,
          carbsG: 18,
          fatG: 22,
          assumption: "180 g grilled chicken",
          rawInput: "chicken salad for lunch",
        }),
      }),
      createEnv(),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as MealEntry;

    const patchRes = await app.fetch(
      authedRequest(`/api/meals/${created.id}`, cookieVal, {
        method: "PATCH",
        body: JSON.stringify({ mealSlot: null, assumption: null }),
      }),
      createEnv(),
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as MealEntry;
    expect(patched.mealSlot).toBeNull();
    expect(patched.assumption).toBeNull();
    expect(patched.name).toBe("Chicken salad");
    expect(patched.kcal).toBe(420);
    expect(patched.proteinG).toBe(35);
    expect(patched.carbsG).toBe(18);
    expect(patched.fatG).toBe(22);
    expect(patched.loggedAt).toBe("2026-06-15T12:00:00.000Z");
    expect(patched.rawInput).toBe("chicken salad for lunch");
  });

  it("handles direct empty or all-undefined updateMealEntry calls without throwing No values to set", async () => {
    const created = await createMealEntry(
      dbHandle.db,
      {
        clientRequestId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        entryDate: "2026-06-15",
        loggedAt: "2026-06-15T08:00:00.000Z",
        mealSlot: "breakfast",
        name: "Yogurt",
        kcal: 150,
        proteinG: 15,
        carbsG: 12,
        fatG: 4,
        source: "user",
        assumption: "170 g cup",
        rawInput: null,
        savedFoodId: null,
        loggedAmount: null,
        loggedUnit: null,
      },
      "2026-06-15T08:00:00.000Z",
    );
    if (!("meal" in created)) {
      throw new Error("Expected created meal entry");
    }

    const emptyUpdated = await updateMealEntry(
      dbHandle.db,
      created.meal.id,
      {},
      "2026-06-15T09:00:00.000Z",
    );
    expect(emptyUpdated).toEqual({
      ...created.meal,
      updatedAt: "2026-06-15T09:00:00.000Z",
    });

    const undefinedUpdated = await updateMealEntry(
      dbHandle.db,
      created.meal.id,
      { name: undefined, mealSlot: undefined, assumption: undefined },
      "2026-06-15T10:00:00.000Z",
    );
    expect(undefinedUpdated).toEqual({
      ...created.meal,
      updatedAt: "2026-06-15T10:00:00.000Z",
    });
  });

  it("executes getDailyDiary entry reads in a single db.batch() call for populated, NULL, and empty days", async () => {
    const cookieVal = await loginAndGetCookie();

    const mealWithNulls = await app.fetch(
      authedRequest("/api/meals", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          clientRequestId: "12121212-1212-4121-8121-121212121212",
          entryDate: "2026-06-15",
          loggedAt: "2026-06-15T07:00:00.000Z",
          mealSlot: null,
          name: "Black coffee",
          kcal: 5,
          proteinG: 0,
          carbsG: 1,
          fatG: 0,
          assumption: null,
          rawInput: null,
        }),
      }),
      createEnv(),
    );
    expect(mealWithNulls.status).toBe(201);

    const hydRes = await app.fetch(
      authedRequest("/api/hydration", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          clientRequestId: "34343434-3434-4343-8343-343434343434",
          entryDate: "2026-06-15",
          loggedAt: "2026-06-15T07:30:00.000Z",
          amountMl: 300,
          source: "quick_add",
        }),
      }),
      createEnv(),
    );
    expect(hydRes.status).toBe(201);

    const batchSpy = vi.spyOn(dbHandle.db, "batch");

    const populatedRes = await app.fetch(
      authedRequest("/api/diary?date=2026-06-15", cookieVal),
      createEnv(),
    );
    expect(populatedRes.status).toBe(200);
    expect(batchSpy).toHaveBeenCalledTimes(1);
    const populatedBody = (await populatedRes.json()) as {
      meals: MealEntry[];
      hydration: Array<{ amountMl: number }>;
    };
    expect(populatedBody.meals).toHaveLength(1);
    expect(populatedBody.meals[0]?.mealSlot).toBeNull();
    expect(populatedBody.meals[0]?.assumption).toBeNull();
    expect(populatedBody.meals[0]?.rawInput).toBeNull();
    expect(populatedBody.hydration).toHaveLength(1);
    expect(populatedBody.hydration[0]?.amountMl).toBe(300);

    batchSpy.mockClear();

    const emptyRes = await app.fetch(
      authedRequest("/api/diary?date=2026-06-16", cookieVal),
      createEnv(),
    );
    expect(emptyRes.status).toBe(200);
    expect(batchSpy).toHaveBeenCalledTimes(1);
    const emptyBody = (await emptyRes.json()) as { meals: MealEntry[]; hydration: unknown[] };
    expect(emptyBody.meals).toEqual([]);
    expect(emptyBody.hydration).toEqual([]);
  });

  it("validates savedFoodId FK errors (400), 4B-i portion pair edits, and post-delete idempotent retry (200)", async () => {
    const cookieVal = await loginAndGetCookie();

    // Nonexistent savedFoodId returns 400 fieldErrors.savedFoodId via DrizzleQueryError.cause unwrapping.
    const missingFkRes = await app.fetch(
      authedRequest("/api/meals", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          clientRequestId: "fk-missing-1",
          entryDate: "2026-06-15",
          name: "Ghost Food",
          kcal: 100,
          proteinG: 5,
          carbsG: 10,
          fatG: 4,
          source: "saved_food",
          savedFoodId: "missing-sf-id",
          loggedAmount: 100,
          loggedUnit: "g",
        }),
      }),
      createEnv(),
    );
    expect(missingFkRes.status).toBe(400);
    const missingFkBody = (await missingFkRes.json()) as {
      fieldErrors?: { savedFoodId?: string };
    };
    expect(missingFkBody.fieldErrors?.savedFoodId).toBeTruthy();

    // Amendment #8: source !== "saved_food" with savedFoodId rejected with 400.
    const badSourceRes = await app.fetch(
      authedRequest("/api/meals", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          clientRequestId: "bad-src-1",
          entryDate: "2026-06-15",
          name: "Manual Meal",
          kcal: 100,
          proteinG: 5,
          carbsG: 10,
          fatG: 4,
          source: "user",
          savedFoodId: "sf-any",
        }),
      }),
      createEnv(),
    );
    expect(badSourceRes.status).toBe(400);

    // Create a real Saved Food, log a linked meal, update/clear portion pair, delete food, and retry POST.
    const sfRes = await app.fetch(
      authedRequest("/api/saved-foods", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          name: "Rolled Oats",
          referenceAmount: 100,
          referenceUnit: "g",
          kcal: 389,
          proteinG: 16.9,
          carbsG: 66.3,
          fatG: 6.9,
        }),
      }),
      createEnv(),
    );
    expect(sfRes.status).toBe(201);
    const sf = (await sfRes.json()) as { id: string };

    const mealPayload = {
      clientRequestId: "oats-retry-1",
      entryDate: "2026-06-15",
      name: "Rolled Oats",
      kcal: 778,
      proteinG: 33.8,
      carbsG: 132.6,
      fatG: 13.8,
      source: "saved_food" as const,
      savedFoodId: sf.id,
      loggedAmount: 200,
      loggedUnit: "g" as const,
    };

    const createLinkedRes = await app.fetch(
      authedRequest("/api/meals", cookieVal, {
        method: "POST",
        body: JSON.stringify(mealPayload),
      }),
      createEnv(),
    );
    expect(createLinkedRes.status).toBe(201);
    const linkedMeal = (await createLinkedRes.json()) as MealEntry;

    // 4B-i: Update portion pair together.
    const updatePairRes = await app.fetch(
      authedRequest(`/api/meals/${linkedMeal.id}`, cookieVal, {
        method: "PATCH",
        body: JSON.stringify({ loggedAmount: 150, loggedUnit: "g" }),
      }),
      createEnv(),
    );
    expect(updatePairRes.status).toBe(200);
    expect((await updatePairRes.json()) as MealEntry).toMatchObject({
      loggedAmount: 150,
      loggedUnit: "g",
      savedFoodId: sf.id,
    });

    // Reject immutable savedFoodId and half-pair updates.
    expect(
      (
        await app.fetch(
          authedRequest(`/api/meals/${linkedMeal.id}`, cookieVal, {
            method: "PATCH",
            body: JSON.stringify({ savedFoodId: null }),
          }),
          createEnv(),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await app.fetch(
          authedRequest(`/api/meals/${linkedMeal.id}`, cookieVal, {
            method: "PATCH",
            body: JSON.stringify({ loggedAmount: 120 }),
          }),
          createEnv(),
        )
      ).status,
    ).toBe(400);

    // Clear portion pair together.
    const clearPairRes = await app.fetch(
      authedRequest(`/api/meals/${linkedMeal.id}`, cookieVal, {
        method: "PATCH",
        body: JSON.stringify({ loggedAmount: null, loggedUnit: null }),
      }),
      createEnv(),
    );
    expect(clearPairRes.status).toBe(200);
    expect((await clearPairRes.json()) as MealEntry).toMatchObject({
      loggedAmount: null,
      loggedUnit: null,
    });

    // Delete referenced Saved Food -> ON DELETE SET NULL on meal_entries.
    const delSfRes = await app.fetch(
      authedRequest(`/api/saved-foods/${sf.id}`, cookieVal, { method: "DELETE" }),
      createEnv(),
    );
    expect(delSfRes.status).toBe(200);

    // Amendment #8: idempotent POST retry with the same clientRequestId returns 200 OK with savedFoodId=null.
    const retryRes = await app.fetch(
      authedRequest("/api/meals", cookieVal, {
        method: "POST",
        body: JSON.stringify(mealPayload),
      }),
      createEnv(),
    );
    expect(retryRes.status).toBe(200);
    expect((await retryRes.json()) as MealEntry).toMatchObject({
      id: linkedMeal.id,
      clientRequestId: "oats-retry-1",
      savedFoodId: null,
      kcal: 778,
    });
  });
});
