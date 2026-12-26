import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { MealEntry } from "../shared/diary.ts";
import type { SavedFood, SavedFoodListItem } from "../shared/savedFoods.ts";
import { hashPassphrase } from "./auth/crypto.ts";
import { SESSION_COOKIE_NAME } from "./auth/session.ts";
import type { AppBindings } from "./env.ts";
import { createApp } from "./index.ts";
import { updateSavedFood } from "./savedFoods.ts";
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

describe("Worker Saved Foods HTTP boundary seam", () => {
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
          "CF-Connecting-IP": "198.51.100.20",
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

  it("enforces auth (401 before 413), unconfigured secrets (503), CSRF (403), 415, 413, and no-store", async () => {
    const unconfigured = await app.fetch(
      new Request(`${BASE_URL}/api/saved-foods`, { method: "GET" }),
      createEnv({ OWNER_PASSPHRASE_HASH: undefined }),
    );
    expect(unconfigured.status).toBe(503);
    expect(unconfigured.headers.get("Cache-Control")).toBe("no-store");

    const unauthOversized = await app.fetch(
      new Request(`${BASE_URL}/api/saved-foods`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: BASE_URL },
        body: JSON.stringify({ name: "x".repeat(5000) }),
      }),
      createEnv(),
    );
    expect(unauthOversized.status).toBe(401);

    const cookieVal = await loginAndGetCookie();

    const badOrigin = await app.fetch(
      new Request(`${BASE_URL}/api/saved-foods`, {
        method: "POST",
        headers: {
          Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}`,
          "Content-Type": "application/json",
          Origin: "https://evil.example.com",
        },
        body: JSON.stringify({}),
      }),
      createEnv(),
    );
    expect(badOrigin.status).toBe(403);

    const badContentType = await app.fetch(
      new Request(`${BASE_URL}/api/saved-foods/sf-1`, {
        method: "DELETE",
        headers: {
          Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}`,
          Origin: BASE_URL,
          "Content-Type": "text/plain",
        },
      }),
      createEnv(),
    );
    expect(badContentType.status).toBe(415);

    const oversized = await app.fetch(
      authedRequest("/api/saved-foods", cookieVal, {
        method: "POST",
        body: JSON.stringify({ name: "a".repeat(4500) }),
      }),
      createEnv(),
    );
    expect(oversized.status).toBe(413);
    expect(oversized.headers.get("Cache-Control")).toBe("no-store");
  });

  it("handles POST creation, diacritic-insensitive 409 duplicates (including concurrent races), and 1A-ii validation", async () => {
    const cookieVal = await loginAndGetCookie();

    const firstRes = await app.fetch(
      authedRequest("/api/saved-foods", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          name: "  Caffè  ",
          referenceAmount: 100,
          referenceUnit: "ml",
          kcal: 2,
          proteinG: 0.1,
          carbsG: 0,
          fatG: 0,
        }),
      }),
      createEnv(),
    );
    expect(firstRes.status).toBe(201);
    expect(firstRes.headers.get("Cache-Control")).toBe("no-store");
    const created = (await firstRes.json()) as SavedFood;
    expect(created.name).toBe("Caffè");
    expect(created.normalizedName).toBe("caffe");

    // Diacritic/case duplicate returns 409 Conflict with fieldErrors.name.
    const dupRes = await app.fetch(
      authedRequest("/api/saved-foods", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          name: "CAFFE",
          referenceAmount: 100,
          referenceUnit: "ml",
          kcal: 2,
          proteinG: 0,
          carbsG: 0,
          fatG: 0,
        }),
      }),
      createEnv(),
    );
    expect(dupRes.status).toBe(409);
    const dupBody = (await dupRes.json()) as {
      error: string;
      fieldErrors?: { name?: string };
    };
    expect(dupBody.fieldErrors?.name).toBeTruthy();

    // Concurrent duplicate POSTs yield exactly 1x 201 and 2x 409 with zero 500s.
    const raceResponses = await Promise.all(
      ["Greek Yogurt", "greek  yogurt", "Gréék yogurt"].map((name) =>
        Promise.resolve(
          app.fetch(
            authedRequest("/api/saved-foods", cookieVal, {
              method: "POST",
              body: JSON.stringify({
                name,
                referenceAmount: 100,
                referenceUnit: "g",
                kcal: 59,
                proteinG: 10,
                carbsG: 3.6,
                fatG: 0.4,
              }),
            }),
            createEnv(),
          ),
        ),
      ),
    );
    const statuses = raceResponses.map((res) => res.status).toSorted((a, b) => a - b);
    expect(statuses).toEqual([201, 409, 409]);

    // 1A-ii rejected on POST.
    const badServing = await app.fetch(
      authedRequest("/api/saved-foods", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          name: "Whey",
          referenceAmount: 100,
          referenceUnit: "g",
          defaultServingLabel: "1 scoop",
          kcal: 400,
          proteinG: 80,
          carbsG: 10,
          fatG: 5,
        }),
      }),
      createEnv(),
    );
    expect(badServing.status).toBe(400);
    const badServingBody = (await badServing.json()) as {
      fieldErrors?: { defaultServingAmount?: string };
    };
    expect(badServingBody.fieldErrors?.defaultServingAmount).toBeTruthy();
  });

  it("supports GET /api/saved-foods search bounds, wildcard escaping, diacritic folding, and usage-frequency ordering", async () => {
    vi.setSystemTime(new Date("2026-06-15T07:55:00.000Z"));
    const cookieVal = await loginAndGetCookie();

    // Pre-normalization bound check (Amendment #9).
    const tooLong = await app.fetch(
      authedRequest(`/api/saved-foods?q=${encodeURIComponent("a".repeat(201))}`, cookieVal),
      createEnv(),
    );
    expect(tooLong.status).toBe(400);

    const createFood = async (
      name: string,
      updatedAt: string,
      unit: "g" | "ml" | "serving" = "g",
    ): Promise<SavedFood> => {
      vi.setSystemTime(new Date(updatedAt));
      const res = await app.fetch(
        authedRequest("/api/saved-foods", cookieVal, {
          method: "POST",
          body: JSON.stringify({
            name,
            referenceAmount: unit === "serving" ? 1 : 100,
            referenceUnit: unit,
            kcal: 100,
            proteinG: 10,
            carbsG: 10,
            fatG: 2,
          }),
        }),
        createEnv(),
      );
      expect(res.status).toBe(201);
      return (await res.json()) as SavedFood;
    };

    const pctFood = await createFood("100% Oats", "2026-06-15T08:00:00.000Z");
    const nonPctFood = await createFood("1000 Oats", "2026-06-15T08:01:00.000Z");
    const caffeFood = await createFood("Caffè Latte", "2026-06-15T08:02:00.000Z", "ml");
    const underscoreFood = await createFood("Mix_A", "2026-06-15T08:03:00.000Z");
    await createFood("MixXA", "2026-06-15T08:04:00.000Z");
    const backslashFood = await createFood("Half\\Whole", "2026-06-15T08:05:00.000Z");

    const logFood = async (food: SavedFood, loggedAt: string, reqId: string) => {
      const res = await app.fetch(
        authedRequest("/api/meals", cookieVal, {
          method: "POST",
          body: JSON.stringify({
            clientRequestId: reqId,
            entryDate: "2026-06-15",
            loggedAt,
            name: food.name,
            kcal: 100,
            proteinG: 10,
            carbsG: 10,
            fatG: 2,
            source: "saved_food",
            savedFoodId: food.id,
            loggedAmount: 100,
            loggedUnit: food.referenceUnit,
          }),
        }),
        createEnv(),
      );
      expect(res.status).toBe(201);
    };

    // pctFood used 2x (older), caffeFood used 1x (newer), nonPctFood used 1x (older).
    await logFood(pctFood, "2026-06-15T09:00:00.000Z", "sf-use-1");
    await logFood(pctFood, "2026-06-15T09:05:00.000Z", "sf-use-2");
    await logFood(nonPctFood, "2026-06-15T09:10:00.000Z", "sf-use-3");
    await logFood(caffeFood, "2026-06-15T10:00:00.000Z", "sf-use-4");

    // Blank / combining-mark-only queries return the full unfiltered ordered list.
    for (const q of ["", "   ", "\u0301"]) {
      const res = await app.fetch(
        authedRequest(`/api/saved-foods?q=${encodeURIComponent(q)}`, cookieVal),
        createEnv(),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { items: SavedFoodListItem[] };
      expect(body.items.map((item) => item.name)).toEqual([
        "100% Oats",
        "Caffè Latte",
        "1000 Oats",
        "Half\\Whole", // never used, most recent updated_at
        "MixXA", // never used, middle updated_at
        "Mix_A", // never used, older updated_at
      ]);
      expect(body.items[0]?.usageCount).toBe(2);
      expect(body.items[0]?.lastUsedAt).toBe("2026-06-15T09:05:00.000Z");
      expect(body.items[4]?.usageCount).toBe(0);
      expect(body.items[4]?.lastUsedAt).toBeNull();
    }

    // Wildcard escaping: '%' and '_' match literally.
    const pctRes = await app.fetch(
      authedRequest(`/api/saved-foods?q=${encodeURIComponent("100%")}`, cookieVal),
      createEnv(),
    );
    const pctBody = (await pctRes.json()) as { items: SavedFoodListItem[] };
    expect(pctBody.items.map((i) => i.id)).toEqual([pctFood.id]);

    const underRes = await app.fetch(
      authedRequest(`/api/saved-foods?q=${encodeURIComponent("mix_")}`, cookieVal),
      createEnv(),
    );
    const underBody = (await underRes.json()) as { items: SavedFoodListItem[] };
    expect(underBody.items.map((i) => i.id)).toEqual([underscoreFood.id]);

    const slashRes = await app.fetch(
      authedRequest(`/api/saved-foods?q=${encodeURIComponent("half\\")}`, cookieVal),
      createEnv(),
    );
    const slashBody = (await slashRes.json()) as { items: SavedFoodListItem[] };
    expect(slashBody.items.map((i) => i.id)).toEqual([backslashFood.id]);

    // Diacritic-insensitive search matches accented display name.
    const accentRes = await app.fetch(
      authedRequest(`/api/saved-foods?q=${encodeURIComponent("caffe")}`, cookieVal),
      createEnv(),
    );
    const accentBody = (await accentRes.json()) as { items: SavedFoodListItem[] };
    expect(accentBody.items.map((i) => i.id)).toEqual([caffeFood.id]);
  });

  it("handles PATCH preservation, same-row rename, cross-row 409, 1A-ii partial-PATCH CHECK, 404 precedence, and DELETE ON DELETE SET NULL", async () => {
    const cookieVal = await loginAndGetCookie();

    const eggRes = await app.fetch(
      authedRequest("/api/saved-foods", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          name: "Large Egg",
          referenceAmount: 100,
          referenceUnit: "g",
          defaultServingAmount: 55,
          defaultServingLabel: "large egg",
          kcal: 143,
          proteinG: 12.6,
          carbsG: 0.7,
          fatG: 9.5,
        }),
      }),
      createEnv(),
    );
    const egg = (await eggRes.json()) as SavedFood;

    const oatsRes = await app.fetch(
      authedRequest("/api/saved-foods", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          name: "Oats",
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
    const oats = (await oatsRes.json()) as SavedFood;

    const soupRes = await app.fetch(
      authedRequest("/api/saved-foods", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          name: "Soup Bowl",
          referenceAmount: 1,
          referenceUnit: "serving",
          defaultServingLabel: "1 bowl",
          kcal: 220,
          proteinG: 8,
          carbsG: 24,
          fatG: 10,
        }),
      }),
      createEnv(),
    );
    const soup = (await soupRes.json()) as SavedFood;

    // Log a Meal Entry linked to Large Egg.
    const mealRes = await app.fetch(
      authedRequest("/api/meals", cookieVal, {
        method: "POST",
        body: JSON.stringify({
          clientRequestId: "egg-meal-1",
          entryDate: "2026-06-15",
          name: "Large Egg",
          kcal: 157,
          proteinG: 13.9,
          carbsG: 0.8,
          fatG: 10.5,
          source: "saved_food",
          savedFoodId: egg.id,
          loggedAmount: 110,
          loggedUnit: "g",
          assumption: "2 × large egg (110 g)",
        }),
      }),
      createEnv(),
    );
    const loggedMeal = (await mealRes.json()) as MealEntry;
    expect(mealRes.status).toBe(201);

    // Same-row casing/spacing edit succeeds AND omitted defaultServing fields stay preserved.
    const renameSelf = await app.fetch(
      authedRequest(`/api/saved-foods/${egg.id}`, cookieVal, {
        method: "PATCH",
        body: JSON.stringify({ name: "  large   EGG  ", kcal: 160 }),
      }),
      createEnv(),
    );
    expect(renameSelf.status).toBe(200);
    const renamed = (await renameSelf.json()) as SavedFood;
    expect(renamed.name).toBe("large   EGG");
    expect(renamed.kcal).toBe(160);
    expect(renamed.defaultServingAmount).toBe(55);
    expect(renamed.defaultServingLabel).toBe("large egg");

    // Cross-row collision returns 409 Conflict (unwrapping DrizzleQueryError.cause).
    const collideRes = await app.fetch(
      authedRequest(`/api/saved-foods/${egg.id}`, cookieVal, {
        method: "PATCH",
        body: JSON.stringify({ name: "oats" }),
      }),
      createEnv(),
    );
    expect(collideRes.status).toBe(409);

    // Missing ID takes precedence over colliding name -> 404 (NOT 409).
    const missingCollide = await app.fetch(
      authedRequest("/api/saved-foods/nonexistent-id", cookieVal, {
        method: "PATCH",
        body: JSON.stringify({ name: "oats" }),
      }),
      createEnv(),
    );
    expect(missingCollide.status).toBe(404);

    // Amendment #6: partial PATCH clearing amount on 'g' food with label -> 400 fieldErrors.defaultServingAmount.
    const clearAmtRes = await app.fetch(
      authedRequest(`/api/saved-foods/${egg.id}`, cookieVal, {
        method: "PATCH",
        body: JSON.stringify({ defaultServingAmount: null }),
      }),
      createEnv(),
    );
    expect(clearAmtRes.status).toBe(400);
    const clearAmtBody = (await clearAmtRes.json()) as {
      fieldErrors?: { defaultServingAmount?: string };
    };
    expect(clearAmtBody.fieldErrors?.defaultServingAmount).toBeTruthy();

    // Switching 'serving' -> 'g' when label exists and amount is null -> 400.
    const switchUnitRes = await app.fetch(
      authedRequest(`/api/saved-foods/${soup.id}`, cookieVal, {
        method: "PATCH",
        body: JSON.stringify({ referenceUnit: "g" }),
      }),
      createEnv(),
    );
    expect(switchUnitRes.status).toBe(400);

    // Direct empty/all-undefined updateSavedFood call does not throw "No values to set".
    const untouched = await updateSavedFood(dbHandle.db, oats.id, {}, "2026-06-15T12:00:00.000Z");
    expect("food" in untouched).toBe(true);

    // Historical Meal Entry snapshot was NOT altered by editing Large Egg.
    const diaryAfterPatch = (await (
      await app.fetch(authedRequest("/api/diary?date=2026-06-15", cookieVal), createEnv())
    ).json()) as { meals: MealEntry[] };
    expect(diaryAfterPatch.meals[0]?.kcal).toBe(157);
    expect(diaryAfterPatch.meals[0]?.name).toBe("Large Egg");

    // DELETE Large Egg returns 200, repeat returns 404, historical Meal Entry preserved with savedFoodId=null.
    const delRes = await app.fetch(
      authedRequest(`/api/saved-foods/${egg.id}`, cookieVal, { method: "DELETE" }),
      createEnv(),
    );
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ ok: true, id: egg.id });

    const delAgain = await app.fetch(
      authedRequest(`/api/saved-foods/${egg.id}`, cookieVal, { method: "DELETE" }),
      createEnv(),
    );
    expect(delAgain.status).toBe(404);

    const diaryAfterDelete = (await (
      await app.fetch(authedRequest("/api/diary?date=2026-06-15", cookieVal), createEnv())
    ).json()) as { meals: MealEntry[] };
    expect(diaryAfterDelete.meals).toHaveLength(1);
    expect(diaryAfterDelete.meals[0]).toMatchObject({
      id: loggedMeal.id,
      name: "Large Egg",
      kcal: 157,
      proteinG: 13.9,
      carbsG: 0.8,
      fatG: 10.5,
      source: "saved_food",
      savedFoodId: null,
      loggedAmount: 110,
      loggedUnit: "g",
    });
  });

  it("rethrows unrelated CHECK constraint errors as 500 and fails closed without leaking food names on corrupted rows", async () => {
    const cookieVal = await loginAndGetCookie();

    // Unrelated CHECK error (kcal > 20000 via trigger) MUST bubble as 500, not 400 defaultServingAmount.
    dbHandle.rawDb.exec(`
      CREATE TRIGGER fail_unrelated_check BEFORE UPDATE ON saved_foods
      BEGIN
        SELECT RAISE(ABORT, 'CHECK constraint failed: unrelated_invariant');
      END;
    `);
    await dbHandle.db
      .prepare(
        `INSERT INTO saved_foods (
          id, name, normalized_name, reference_amount, reference_unit,
          default_serving_amount, default_serving_label,
          kcal, protein_g, carbs_g, fat_g, created_at, updated_at
        ) VALUES ('sf-trig', 'SecretFoodName', 'secretfoodname', 100, 'g', NULL, NULL, 100, 0, 0, 0, '2026-06-15T08:00:00.000Z', '2026-06-15T08:00:00.000Z')`,
      )
      .run();

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const trigRes = await app.fetch(
      authedRequest("/api/saved-foods/sf-trig", cookieVal, {
        method: "PATCH",
        body: JSON.stringify({ defaultServingAmount: 50 }),
      }),
      createEnv(),
    );
    expect(trigRes.status).toBe(500);

    // Corrupted persisted row (invalid ISO updated_at) fails closed with 500 and logs no food name.
    dbHandle.rawDb.exec("DROP TRIGGER fail_unrelated_check;");
    dbHandle.rawDb
      .prepare("UPDATE saved_foods SET updated_at = 'not-a-date' WHERE id = 'sf-trig'")
      .run();

    errorSpy.mockClear();
    const corruptRes = await app.fetch(authedRequest("/api/saved-foods", cookieVal), createEnv());
    expect(corruptRes.status).toBe(500);
    const logged = errorSpy.mock.calls.flat().join(" ");
    expect(logged).toContain("saved_food_corrupted_row");
    expect(logged).not.toContain("SecretFoodName");
    expect(logged).not.toContain("secretfoodname");

    // Broken D1 returns generic 500 without SQL leaks.
    const brokenRes = await app.fetch(
      authedRequest("/api/saved-foods", cookieVal),
      createEnv({ DB: createFailingD1Database() }),
    );
    expect(brokenRes.status).toBe(500);
    expect(await brokenRes.text()).not.toContain("SELECT");
  });
});
