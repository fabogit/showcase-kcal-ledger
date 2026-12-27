import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { EstimationProviderError, type EstimationResponse } from "../shared/estimation.ts";
import { hashPassphrase } from "./auth/crypto.ts";
import { SESSION_COOKIE_NAME } from "./auth/session.ts";
import type { AppBindings } from "./env.ts";
import type { GeminiStructuredClient } from "./estimation/geminiClient.ts";
import { createApp } from "./index.ts";
import { createSavedFood, listTopSavedFoods } from "./savedFoods.ts";
import { createTestD1Database, type TestD1DatabaseHandle } from "./test/sqliteD1.ts";

const OWNER_PASSPHRASE = "correct-horse-battery-staple-99";
const SESSION_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const BASE_URL = "https://kcal-ledger.example.workers.dev";
const TEST_GEMINI_KEY = "AIza-test-secret-never-log-me";

function extractCookieValue(setCookieHeader: string | null, name: string): string | null {
  if (!setCookieHeader) {
    return null;
  }
  const match = new RegExp(`(?:^|,\\s*)${name}=([^;]+)`).exec(setCookieHeader);
  return match ? match[1] : null;
}

describe("Worker POST /api/estimate HTTP boundary seam", () => {
  let dbHandle: TestD1DatabaseHandle;
  let passphraseHash: string;

  beforeEach(async () => {
    dbHandle = createTestD1Database();
    passphraseHash = await hashPassphrase(OWNER_PASSPHRASE);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    dbHandle.close();
  });

  function createEnv(overrides: Partial<AppBindings> = {}): AppBindings {
    return {
      DB: dbHandle.db,
      OWNER_PASSPHRASE_HASH: passphraseHash,
      SESSION_SECRET,
      GEMINI_API_KEY: TEST_GEMINI_KEY,
      ...overrides,
    };
  }

  async function loginAndGetCookie(app: ReturnType<typeof createApp>): Promise<string> {
    const res = await app.fetch(
      new Request(`${BASE_URL}/api/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE_URL,
          "CF-Connecting-IP": "198.51.100.30",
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

  function authedPost(
    cookieVal: string,
    body: string,
    extraHeaders: Record<string, string> = {},
  ): Request {
    return new Request(`${BASE_URL}/api/estimate`, {
      method: "POST",
      headers: {
        Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}`,
        "Content-Type": "application/json",
        Origin: BASE_URL,
        ...extraHeaders,
      },
      body,
    });
  }

  function countRows(): { meals: number; hydration: number } {
    const meals = dbHandle.rawDb.prepare("SELECT COUNT(*) AS count FROM meal_entries").get() as {
      count: number;
    };
    const hydration = dbHandle.rawDb
      .prepare("SELECT COUNT(*) AS count FROM hydration_entries")
      .get() as { count: number };
    return { meals: meals.count, hydration: hydration.count };
  }

  it("enforces auth (503/401), CSRF (403/415), no-store, and 8 KiB limit (allowing 1000-char multibyte text)", async () => {
    const app = createApp();
    const cookieVal = await loginAndGetCookie(app);

    const unconfigured = await app.fetch(
      new Request(`${BASE_URL}/api/estimate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: BASE_URL },
        body: JSON.stringify({ text: "oats", mode: "manual" }),
      }),
      createEnv({ OWNER_PASSPHRASE_HASH: undefined }),
    );
    expect(unconfigured.status).toBe(503);
    expect(unconfigured.headers.get("Cache-Control")).toBe("no-store");

    const unauth = await app.fetch(
      new Request(`${BASE_URL}/api/estimate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: BASE_URL },
        body: JSON.stringify({ text: "oats", mode: "manual" }),
      }),
      createEnv(),
    );
    expect(unauth.status).toBe(401);

    const badCsrf = await app.fetch(
      authedPost(cookieVal, JSON.stringify({ text: "oats", mode: "manual" }), {
        Origin: "https://evil.example",
      }),
      createEnv(),
    );
    expect(badCsrf.status).toBe(403);

    const badType = await app.fetch(
      new Request(`${BASE_URL}/api/estimate`, {
        method: "POST",
        headers: {
          Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}`,
          "Content-Type": "text/plain",
          Origin: BASE_URL,
        },
        body: "oats",
      }),
      createEnv(),
    );
    expect(badType.status).toBe(415);

    const tooLarge = await app.fetch(
      authedPost(cookieVal, JSON.stringify({ text: "x".repeat(9000), mode: "manual" })),
      createEnv(),
    );
    expect(tooLarge.status).toBe(413);

    // 1000 emoji/multibyte UTF-8 characters = 4000 bytes -> MUST pass 8 KiB body limit
    const emojiPrompt = "🍎".repeat(500);
    const validUtf8 = await app.fetch(
      authedPost(cookieVal, JSON.stringify({ text: emojiPrompt, mode: "manual" })),
      createEnv(),
    );
    expect(validUtf8.status).toBe(200);
  });

  it("supports manual mode with zero DB/AI calls and enforces zero DB writes across all modes", async () => {
    const generateJson = vi.fn<GeminiStructuredClient["generateJson"]>(async () =>
      JSON.stringify({
        items: [
          {
            name: "Pasta al Pomodoro",
            kcal: 480,
            proteinG: 15,
            carbsG: 78,
            fatG: 11,
            mealSlot: "lunch",
            confidence: "medium",
            assumption: "Medium bowl",
            savedFoodId: null,
            loggedAmount: null,
            loggedUnit: null,
          },
        ],
        waterMl: 300,
        inferredMealSlot: "lunch",
      }),
    );
    const app = createApp({ createGeminiClient: () => ({ generateJson }) });
    const cookieVal = await loginAndGetCookie(app);

    await createSavedFood(dbHandle.db, {
      name: "Rolled Oats",
      referenceAmount: 100,
      referenceUnit: "g",
      defaultServingAmount: null,
      defaultServingLabel: null,
      kcal: 389,
      proteinG: 16.9,
      carbsG: 66.3,
      fatG: 6.9,
    });
    await createSavedFood(dbHandle.db, {
      name: "Olive Oil",
      referenceAmount: 100,
      referenceUnit: "g",
      defaultServingAmount: null,
      defaultServingLabel: null,
      kcal: 884,
      proteinG: 0,
      carbsG: 0,
      fatG: 100,
    });

    // manual mode works even with missing GEMINI_API_KEY
    const manualRes = await app.fetch(
      authedPost(cookieVal, JSON.stringify({ text: "two eggs", mode: "manual" })),
      createEnv({ GEMINI_API_KEY: undefined }),
    );
    expect(manualRes.status).toBe(200);
    const manualBody = (await manualRes.json()) as EstimationResponse;
    expect(manualBody.fallbackSuggested).toBe(true);
    expect(manualBody.providerId).toBe("manual");
    expect(generateJson).not.toHaveBeenCalled();

    // hybrid exact match hits local Saved Food with zero Gemini calls (even without key)
    const localRes = await app.fetch(
      authedPost(cookieVal, JSON.stringify({ text: "150 g rolled oats", mode: "hybrid" })),
      createEnv({ GEMINI_API_KEY: undefined }),
    );
    expect(localRes.status).toBe(200);
    const localBody = (await localRes.json()) as EstimationResponse;
    expect(localBody.providerId).toBe("saved_foods_local");
    expect(localBody.items[0]).toMatchObject({
      source: "saved_food",
      loggedAmount: 150,
      loggedUnit: "g",
      kcal: 584,
    });
    expect(generateJson).not.toHaveBeenCalled();

    // hybrid scaled overflow returns deterministic 400 (Amendment #2)
    const overflowRes = await app.fetch(
      authedPost(cookieVal, JSON.stringify({ text: "3000 g olive oil", mode: "hybrid" })),
      createEnv(),
    );
    expect(overflowRes.status).toBe(400);
    expect(generateJson).not.toHaveBeenCalled();

    // hybrid composite miss grounds Gemini with top-30 Saved Foods
    const hybridMissRes = await app.fetch(
      authedPost(cookieVal, JSON.stringify({ text: "pasta con pomodoro e acqua", mode: "hybrid" })),
      createEnv(),
    );
    expect(hybridMissRes.status).toBe(200);
    const hybridMissBody = (await hybridMissRes.json()) as EstimationResponse;
    expect(hybridMissBody.providerId).toBe("gemini");
    expect(hybridMissBody.waterMl).toBe(300);
    expect(generateJson).toHaveBeenCalledTimes(1);
    expect(generateJson.mock.calls[0]?.[0].input).toContain("Rolled Oats");

    // ai_only passes empty saved_foods_candidates (D3-b)
    const aiOnlyRes = await app.fetch(
      authedPost(cookieVal, JSON.stringify({ text: "150 g rolled oats", mode: "ai_only" })),
      createEnv(),
    );
    expect(aiOnlyRes.status).toBe(200);
    expect(generateJson).toHaveBeenCalledTimes(2);
    expect(generateJson.mock.calls[1]?.[0].input).toContain(
      "<saved_foods_candidates>\n[]\n</saved_foods_candidates>",
    );

    // Zero DB writes invariant
    expect(countRows()).toEqual({ meals: 0, hydration: 0 });
  });

  it("maps error codes cleanly (503/429/502/504) and never logs secrets or raw prompt text", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const secretPrompt = "secret-meal-description-12345";

    const scenarios: Array<{
      code: EstimationProviderError["code"];
      expectedStatus: number;
      retryAfter?: number;
      upstreamStatus?: number;
    }> = [
      { code: "rate_limited", expectedStatus: 429, retryAfter: 17, upstreamStatus: 429 },
      { code: "upstream_unavailable", expectedStatus: 502, upstreamStatus: 400 },
      { code: "upstream_unavailable", expectedStatus: 502, upstreamStatus: 401 },
      { code: "upstream_unavailable", expectedStatus: 502, upstreamStatus: 403 },
      { code: "upstream_unavailable", expectedStatus: 503, upstreamStatus: 503 },
      { code: "timeout", expectedStatus: 504 },
      { code: "invalid_output", expectedStatus: 502 },
    ];

    for (const scenario of scenarios) {
      const app = createApp({
        createGeminiClient: () => ({
          generateJson: async () => {
            throw new EstimationProviderError(
              scenario.code,
              `Failed with ${scenario.code}`,
              scenario.retryAfter,
              scenario.upstreamStatus,
            );
          },
        }),
      });
      const cookieVal = await loginAndGetCookie(app);
      const res = await app.fetch(
        authedPost(cookieVal, JSON.stringify({ text: secretPrompt, mode: "ai_only" })),
        createEnv({ GEMINI_MODEL: "gemini-helium" }),
      );
      expect(res.status).toBe(scenario.expectedStatus);
      expect(res.headers.get("Retry-After")).toBe(
        scenario.retryAfter !== undefined ? String(scenario.retryAfter) : null,
      );
    }

    // Missing GEMINI_API_KEY on ai_only -> 503
    const appNoKey = createApp();
    const cookieNoKey = await loginAndGetCookie(appNoKey);
    const noKeyRes = await appNoKey.fetch(
      authedPost(cookieNoKey, JSON.stringify({ text: secretPrompt, mode: "ai_only" })),
      createEnv({ GEMINI_API_KEY: undefined }),
    );
    expect(noKeyRes.status).toBe(503);
    expect((await noKeyRes.json()) as { code?: string }).toMatchObject({ code: "missing_api_key" });

    // Log hygiene: neither API key nor raw prompt ever appears in structured logs
    const serializedLogs = errorSpy.mock.calls.flat().join(" ");
    expect(serializedLogs).not.toContain(TEST_GEMINI_KEY);
    expect(serializedLogs).not.toContain(secretPrompt);
    expect(serializedLogs).not.toContain("Rolled Oats");
  });

  it("caps listTopSavedFoods via the shared Drizzle query helper (Amendment #7)", async () => {
    for (let i = 0; i < 5; i += 1) {
      await createSavedFood(dbHandle.db, {
        name: `Food ${i}`,
        referenceAmount: 100,
        referenceUnit: "g",
        defaultServingAmount: null,
        defaultServingLabel: null,
        kcal: 100 + i,
        proteinG: 5,
        carbsG: 10,
        fatG: 2,
      });
    }
    const top2 = await listTopSavedFoods(dbHandle.db, 2);
    expect(top2).toHaveLength(2);
    expect(await listTopSavedFoods(dbHandle.db, 0)).toEqual([]);
  });
});
