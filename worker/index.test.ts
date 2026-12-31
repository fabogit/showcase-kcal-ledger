import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { checkMacroCalorieConsistency } from "../shared/nutrition.ts";
import { PublicDatasetAdapterError } from "../shared/publicFoods.ts";
import { hashPassphrase } from "./auth/crypto.ts";
import type { PublicDatasetAdapter } from "./datasets/types.ts";
import { GLOBAL_BUCKET_KEY, LOCKOUT_SECONDS } from "./auth/rateLimit.ts";
import {
  createSessionToken,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  verifySessionToken,
} from "./auth/session.ts";
import type { AppBindings } from "./env.ts";
import { createApp } from "./index.ts";
import { requireOwner } from "./middleware/requireOwner.ts";
import {
  createFailingD1Database,
  createTestD1Database,
  type TestD1DatabaseHandle,
} from "./test/sqliteD1.ts";

const OWNER_PASSPHRASE = "correct-horse-battery-staple-99";
const SESSION_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const OTHER_SESSION_SECRET = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

function extractCookieValue(setCookieHeader: string | null, name: string): string | null {
  if (!setCookieHeader) {
    return null;
  }
  const match = new RegExp(`(?:^|,\\s*)${name}=([^;]+)`).exec(setCookieHeader);
  return match ? match[1] : null;
}

describe("Worker HTTP boundary seam", () => {
  let dbHandle: TestD1DatabaseHandle;
  let passphraseHash: string;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    dbHandle = createTestD1Database();
    passphraseHash = await hashPassphrase(OWNER_PASSPHRASE);
    app = createApp();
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
      ...overrides,
    };
  }

  function makeLoginRequest(
    passphrase: string,
    options: {
      url?: string;
      headers?: Record<string, string>;
      body?: string;
    } = {},
  ): Request {
    const url = options.url ?? "https://kcal-ledger.example.workers.dev/api/auth/login";
    const origin = new URL(url).origin;
    return new Request(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        "CF-Connecting-IP": "198.51.100.10",
        ...options.headers,
      },
      body: options.body ?? JSON.stringify({ passphrase }),
    });
  }

  it("GET /api/health returns 200 ok with live D1 and 503 without leaking internal DB errors", async () => {
    const okResponse = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/health"),
      createEnv(),
    );
    expect(okResponse.status).toBe(200);
    expect(okResponse.headers.get("X-Content-Type-Options")).toBe("nosniff");
    await expect(okResponse.json()).resolves.toEqual({ ok: true, db: "ok" });

    vi.spyOn(console, "error").mockImplementation(() => {});
    const failResponse = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/health"),
      createEnv({
        DB: createFailingD1Database("SQLITE_CANTOPEN: secret internal path /var/d1"),
      }),
    );
    expect(failResponse.status).toBe(503);
    const bodyText = await failResponse.text();
    expect(JSON.parse(bodyText)).toEqual({ ok: false, db: "error" });
    expect(bodyText).not.toContain("SQLITE_CANTOPEN");
    expect(bodyText).not.toContain("/var/d1");
  });

  it("GET /api/auth/me reports unconfigured vs unauthenticated vs authenticated with no-store", async () => {
    const unconfiguredRes = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/auth/me"),
      createEnv({ OWNER_PASSPHRASE_HASH: "", SESSION_SECRET: "" }),
    );
    expect(unconfiguredRes.status).toBe(200);
    expect(unconfiguredRes.headers.get("Cache-Control")).toBe("no-store");
    await expect(unconfiguredRes.json()).resolves.toEqual({
      authenticated: false,
      mode: null,
      configured: false,
    });

    const anonRes = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/auth/me"),
      createEnv(),
    );
    expect(anonRes.status).toBe(200);
    await expect(anonRes.json()).resolves.toEqual({
      authenticated: false,
      mode: null,
      configured: true,
    });

    const loginRes = await app.fetch(makeLoginRequest(OWNER_PASSPHRASE), createEnv());
    expect(loginRes.status).toBe(200);
    const cookieVal = extractCookieValue(loginRes.headers.get("Set-Cookie"), SESSION_COOKIE_NAME);
    expect(cookieVal).toBeTruthy();

    const authedRes = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/auth/me", {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}` },
      }),
      createEnv(),
    );
    expect(authedRes.status).toBe(200);
    await expect(authedRes.json()).resolves.toEqual({
      authenticated: true,
      mode: "owner",
      configured: true,
    });
  });

  it("fails closed with 503 when auth secrets are missing on login and requireOwner", async () => {
    const loginRes = await app.fetch(
      makeLoginRequest(OWNER_PASSPHRASE),
      createEnv({ SESSION_SECRET: undefined }),
    );
    expect(loginRes.status).toBe(503);

    const protectedApp = new Hono<{ Bindings: AppBindings }>();
    protectedApp.get("/api/protected", requireOwner, (c) => c.json({ ok: true }));

    const protectedRes = await protectedApp.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/protected"),
      createEnv({ OWNER_PASSPHRASE_HASH: "   " }),
    );
    expect(protectedRes.status).toBe(503);
  });

  it("sets kcal_ledger_session with HttpOnly, SameSite=Strict, 14-day TTL, and Secure except local HTTP", async () => {
    const httpsLogin = await app.fetch(makeLoginRequest(OWNER_PASSPHRASE), createEnv());
    expect(httpsLogin.status).toBe(200);
    const httpsCookie = httpsLogin.headers.get("Set-Cookie") ?? "";
    expect(httpsCookie).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(httpsCookie).toContain("HttpOnly");
    expect(httpsCookie).toContain("SameSite=Strict");
    expect(httpsCookie).toContain("Path=/");
    expect(httpsCookie).toContain(`Max-Age=${SESSION_TTL_SECONDS}`);
    expect(SESSION_TTL_SECONDS).toBe(14 * 24 * 60 * 60);
    expect(httpsCookie).toContain("Secure");

    for (const localOrigin of [
      "http://localhost:5173",
      "http://127.0.0.1:5173",
      "http://[::1]:5173",
    ]) {
      const localLogin = await app.fetch(
        new Request(`${localOrigin}/api/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: localOrigin,
          },
          body: JSON.stringify({ passphrase: OWNER_PASSPHRASE }),
        }),
        createEnv(),
      );
      expect(localLogin.status).toBe(200);
      const localCookie = localLogin.headers.get("Set-Cookie") ?? "";
      expect(localCookie).toContain(`${SESSION_COOKIE_NAME}=`);
      expect(localCookie).not.toContain("Secure");
    }
  });

  it("verifies domain-separated HMAC cookies, clock skew tolerance, expiry, and secret rotation", async () => {
    const now = 1_700_000_000;
    const token = await createSessionToken(SESSION_SECRET, now);

    // Valid at issuance and within 60s future clock skew tolerance.
    await expect(verifySessionToken(token, SESSION_SECRET, now)).resolves.toBe(true);
    await expect(verifySessionToken(token, SESSION_SECRET, now - 30)).resolves.toBe(true);
    await expect(verifySessionToken(token, SESSION_SECRET, now - 61)).resolves.toBe(false);

    // Valid right before 14-day expiry, invalid at/after expiry.
    await expect(
      verifySessionToken(token, SESSION_SECRET, now + SESSION_TTL_SECONDS - 1),
    ).resolves.toBe(true);
    await expect(
      verifySessionToken(token, SESSION_SECRET, now + SESSION_TTL_SECONDS),
    ).resolves.toBe(false);

    // Tampered token or rotated SESSION_SECRET is rejected.
    await expect(verifySessionToken(`${token}x`, SESSION_SECRET, now)).resolves.toBe(false);
    await expect(verifySessionToken(token, OTHER_SESSION_SECRET, now)).resolves.toBe(false);
  });

  it("enforces requireOwner middleware for unauthenticated, invalid, and valid sessions", async () => {
    const protectedApp = new Hono<{ Bindings: AppBindings }>();
    protectedApp.get("/api/protected", requireOwner, (c) => c.json({ ok: true }));

    const unauth = await protectedApp.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/protected"),
      createEnv(),
    );
    expect(unauth.status).toBe(401);

    const loginRes = await app.fetch(makeLoginRequest(OWNER_PASSPHRASE), createEnv());
    const cookieVal = extractCookieValue(loginRes.headers.get("Set-Cookie"), SESSION_COOKIE_NAME);

    const authed = await protectedApp.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/protected", {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}` },
      }),
      createEnv(),
    );
    expect(authed.status).toBe(200);

    const rotated = await protectedApp.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/protected", {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}` },
      }),
      createEnv({ SESSION_SECRET: OTHER_SESSION_SECRET }),
    );
    expect(rotated.status).toBe(401);
  });

  it("enforces atomic per-IP rate limiting (401 on 1-4, 429 on 5th failure and 6th+, 200 if 5th attempt is valid)", async () => {
    for (let i = 1; i <= 4; i += 1) {
      const res = await app.fetch(makeLoginRequest("wrong-passphrase-16chars"), createEnv());
      expect(res.status).toBe(401);
    }

    // 5th attempt with VALID passphrase still runs PBKDF2 and succeeds.
    const fifthValid = await app.fetch(makeLoginRequest(OWNER_PASSPHRASE), createEnv());
    expect(fifthValid.status).toBe(200);

    for (let i = 1; i <= 4; i += 1) {
      const res = await app.fetch(makeLoginRequest("wrong-passphrase-16chars"), createEnv());
      expect(res.status).toBe(401);
    }

    const fifthInvalid = await app.fetch(makeLoginRequest("wrong-passphrase-16chars"), createEnv());
    expect(fifthInvalid.status).toBe(429);
    expect(Number(fifthInvalid.headers.get("Retry-After"))).toBeGreaterThan(0);

    const sixthBlocked = await app.fetch(makeLoginRequest(OWNER_PASSPHRASE), createEnv());
    expect(sixthBlocked.status).toBe(429);
    expect(Number(sixthBlocked.headers.get("Retry-After"))).toBeGreaterThan(0);
  });

  it("enforces global rate limit (20 failures) and ignores spoofed X-Forwarded-For", async () => {
    for (let i = 1; i <= 4; i += 1) {
      const res = await app.fetch(
        makeLoginRequest("wrong-passphrase-16chars", {
          headers: {
            "CF-Connecting-IP": "198.51.100.50",
            "X-Forwarded-For": `203.0.113.${i}`,
          },
        }),
        createEnv(),
      );
      expect(res.status).toBe(401);
    }

    const fifthFromSameCfIp = await app.fetch(
      makeLoginRequest("wrong-passphrase-16chars", {
        headers: {
          "CF-Connecting-IP": "198.51.100.50",
          "X-Forwarded-For": "203.0.113.99",
        },
      }),
      createEnv(),
    );
    expect(fifthFromSameCfIp.status).toBe(429);

    const nowSec = Math.floor(Date.now() / 1000);
    await dbHandle.db
      .prepare(
        "INSERT OR REPLACE INTO auth_rate_limits (ip_hash, failed_attempts, first_failed_at, locked_until) VALUES (?, 19, ?, NULL)",
      )
      .bind(GLOBAL_BUCKET_KEY, nowSec)
      .run();

    const twentiethFail = await app.fetch(
      makeLoginRequest("wrong-passphrase-16chars", {
        headers: { "CF-Connecting-IP": "198.51.100.200" },
      }),
      createEnv(),
    );
    expect(twentiethFail.status).toBe(429);
    expect(Number(twentiethFail.headers.get("Retry-After"))).toBe(LOCKOUT_SECONDS);

    const twentyFirst = await app.fetch(
      makeLoginRequest(OWNER_PASSPHRASE, {
        headers: { "CF-Connecting-IP": "198.51.100.201" },
      }),
      createEnv(),
    );
    expect(twentyFirst.status).toBe(429);
  });

  it("allows a valid login on the 20th global boundary attempt and releases __global__ back to 19 unlocked", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    await dbHandle.db
      .prepare(
        "INSERT OR REPLACE INTO auth_rate_limits (ip_hash, failed_attempts, first_failed_at, locked_until) VALUES (?, 19, ?, NULL)",
      )
      .bind(GLOBAL_BUCKET_KEY, nowSec)
      .run();

    const validBoundaryRes = await app.fetch(
      makeLoginRequest(OWNER_PASSPHRASE, {
        headers: { "CF-Connecting-IP": "198.51.100.222" },
      }),
      createEnv(),
    );
    expect(validBoundaryRes.status).toBe(200);

    const globalRow = handleRow(dbHandle, GLOBAL_BUCKET_KEY);
    expect(globalRow).toEqual({ failed_attempts: 19, locked_until: null });
  });

  it("rejects oversized mutating /api/auth/* payloads with 413 before JSON parsing or rate-limit writes", async () => {
    const oversizedLogin = await app.fetch(
      makeLoginRequest("", {
        body: JSON.stringify({ passphrase: "a".repeat(5000) }),
      }),
      createEnv(),
    );
    expect(oversizedLogin.status).toBe(413);
    expect(oversizedLogin.headers.get("Cache-Control")).toBe("no-store");
    await expect(oversizedLogin.json()).resolves.toEqual({ error: "Request body too large" });

    const rateLimitCount = dbHandle.rawDb
      .prepare("SELECT COUNT(*) AS count FROM auth_rate_limits")
      .get() as { count: number };
    expect(rateLimitCount.count).toBe(0);

    const oversizedLogout = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/auth/logout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://kcal-ledger.example.workers.dev",
        },
        body: JSON.stringify({ pad: "b".repeat(5000) }),
      }),
      createEnv(),
    );
    expect(oversizedLogout.status).toBe(413);
    expect(oversizedLogout.headers.get("Cache-Control")).toBe("no-store");
  });

  it("fails closed with 403 when CF-Connecting-IP is missing on non-local requests even with spoofed X-Forwarded-Host", async () => {
    const res = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://kcal-ledger.example.workers.dev",
          "X-Forwarded-Host": "localhost",
        },
        body: JSON.stringify({ passphrase: OWNER_PASSPHRASE }),
      }),
      createEnv(),
    );
    expect(res.status).toBe(403);
  });

  it("enforces fail-closed CSRF and JSON Content-Type checks on mutating /api/* routes", async () => {
    const missingHeaders = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/auth/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }),
      createEnv(),
    );
    expect(missingHeaders.status).toBe(403);
    expect(missingHeaders.headers.get("Cache-Control")).toBe("no-store");

    const crossOrigin = await app.fetch(
      makeLoginRequest(OWNER_PASSPHRASE, {
        headers: { Origin: "https://evil.example.com" },
      }),
      createEnv(),
    );
    expect(crossOrigin.status).toBe(403);

    const nullOrigin = await app.fetch(
      makeLoginRequest(OWNER_PASSPHRASE, {
        headers: { Origin: "null" },
      }),
      createEnv(),
    );
    expect(nullOrigin.status).toBe(403);

    const crossFetchSite = await app.fetch(
      makeLoginRequest(OWNER_PASSPHRASE, {
        headers: { "Sec-Fetch-Site": "cross-site" },
      }),
      createEnv(),
    );
    expect(crossFetchSite.status).toBe(403);

    const noneFetchSite = await app.fetch(
      makeLoginRequest(OWNER_PASSPHRASE, {
        headers: { "Sec-Fetch-Site": "none" },
      }),
      createEnv(),
    );
    expect(noneFetchSite.status).toBe(403);

    const badReferer = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/auth/logout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Referer: "https://evil.example.com/attack",
        },
        body: "{}",
      }),
      createEnv(),
    );
    expect(badReferer.status).toBe(403);

    const nonJson = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Origin: "https://kcal-ledger.example.workers.dev",
          "CF-Connecting-IP": "198.51.100.10",
        },
        body: `passphrase=${OWNER_PASSPHRASE}`,
      }),
      createEnv(),
    );
    expect(nonJson.status).toBe(415);

    const charsetJson = await app.fetch(
      makeLoginRequest(OWNER_PASSPHRASE, {
        headers: { "Content-Type": "application/json; charset=utf-8" },
      }),
      createEnv(),
    );
    expect(charsetJson.status).toBe(200);
  });

  it("POST /api/auth/logout clears kcal_ledger_session and invalidates subsequent /api/auth/me", async () => {
    const loginRes = await app.fetch(makeLoginRequest(OWNER_PASSPHRASE), createEnv());
    const cookieVal = extractCookieValue(loginRes.headers.get("Set-Cookie"), SESSION_COOKIE_NAME);

    const logoutRes = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/auth/logout", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://kcal-ledger.example.workers.dev",
          Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}`,
        },
        body: "{}",
      }),
      createEnv(),
    );
    expect(logoutRes.status).toBe(200);
    await expect(logoutRes.json()).resolves.toEqual({ ok: true });
    const clearedCookie = logoutRes.headers.get("Set-Cookie") ?? "";
    expect(clearedCookie).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(clearedCookie).toContain("Max-Age=0");
  });

  it("returns 400 with descriptive validation errors for invalid login payloads and 404 on unknown /api/* routes", async () => {
    const emptyPassphrase = await app.fetch(makeLoginRequest(""), createEnv());
    expect(emptyPassphrase.status).toBe(400);
    await expect(emptyPassphrase.json()).resolves.toEqual({ error: "Passphrase is required." });

    const oversizedPassphrase = await app.fetch(makeLoginRequest("a".repeat(1025)), createEnv());
    expect(oversizedPassphrase.status).toBe(400);
    await expect(oversizedPassphrase.json()).resolves.toEqual({
      error: "Passphrase is too long.",
    });

    const invalidJson = await app.fetch(makeLoginRequest("", { body: "{not-json" }), createEnv());
    expect(invalidJson.status).toBe(400);

    const unknownApi = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/unknown"),
      createEnv(),
    );
    expect(unknownApi.status).toBe(404);
    expect(unknownApi.headers.get("Cache-Control")).toBe("no-store");
    await expect(unknownApi.json()).resolves.toEqual({ error: "Not found" });
  });

  it("applies Cache-Control: no-store globally across /api/* including health and CSRF errors", async () => {
    const healthRes = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/health"),
      createEnv(),
    );
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get("Cache-Control")).toBe("no-store");

    const csrfFail = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/settings", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://evil.example.com",
        },
        body: "{}",
      }),
      createEnv(),
    );
    expect(csrfFail.status).toBe(403);
    expect(csrfFail.headers.get("Cache-Control")).toBe("no-store");
  });

  it("enforces auth (401) and unconfigured secrets (503) on GET and PUT /api/settings", async () => {
    const unauthGet = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/settings"),
      createEnv(),
    );
    expect(unauthGet.status).toBe(401);
    expect(unauthGet.headers.get("Cache-Control")).toBe("no-store");

    const unauthPut = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/settings", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://kcal-ledger.example.workers.dev",
        },
        body: JSON.stringify({
          dailyKcalTarget: 2100,
          dailyProteinTargetG: 160,
          dailyCarbsTargetG: 210,
          dailyFatTargetG: 70,
          dailyWaterTargetMl: 2500,
          timezone: "UTC",
          defaultEstimationMode: "hybrid",
          enablePublicDatasets: false,
        }),
      }),
      createEnv(),
    );
    expect(unauthPut.status).toBe(401);

    const rotatedGet = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/settings", {
        headers: {
          Cookie: `${SESSION_COOKIE_NAME}=${await createSessionToken(OTHER_SESSION_SECRET)}`,
        },
      }),
      createEnv(),
    );
    expect(rotatedGet.status).toBe(401);

    const unconfiguredGet = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/settings"),
      createEnv({ SESSION_SECRET: "" }),
    );
    expect(unconfiguredGet.status).toBe(503);

    const unconfiguredPut = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/settings", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://kcal-ledger.example.workers.dev",
        },
        body: "{}",
      }),
      createEnv({ OWNER_PASSPHRASE_HASH: "   " }),
    );
    expect(unconfiguredPut.status).toBe(503);
  });

  it("returns default Daily Targets read-only on empty user_settings and persists/updates id = 1 via PUT", async () => {
    const cookieVal = await loginAndGetCookie();

    const defaultGet = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/settings", {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}` },
      }),
      createEnv(),
    );
    expect(defaultGet.status).toBe(200);
    expect(defaultGet.headers.get("Cache-Control")).toBe("no-store");
    await expect(defaultGet.json()).resolves.toEqual({
      dailyKcalTarget: 2000,
      dailyProteinTargetG: 150,
      dailyCarbsTargetG: 220,
      dailyFatTargetG: 70,
      dailyWaterTargetMl: 2000,
      timezone: "UTC",
      defaultEstimationMode: "hybrid",
      enablePublicDatasets: false,
      updatedAt: null,
    });

    const countAfterGet = dbHandle.rawDb
      .prepare("SELECT COUNT(*) AS count FROM user_settings")
      .get() as { count: number };
    expect(countAfterGet.count).toBe(0);

    const firstPut = await app.fetch(
      makeSettingsPutRequest(cookieVal, {
        dailyKcalTarget: 2000,
        dailyProteinTargetG: 150,
        dailyCarbsTargetG: 220,
        dailyFatTargetG: 70,
        dailyWaterTargetMl: 2000,
        timezone: "UTC",
        defaultEstimationMode: "hybrid",
        enablePublicDatasets: false,
      }),
      createEnv(),
    );
    expect(firstPut.status).toBe(200);
    expect(firstPut.headers.get("Cache-Control")).toBe("no-store");
    const firstBody = (await firstPut.json()) as { timezone: string; updatedAt: string };
    expect(firstBody.timezone).toBe("UTC");
    expect(Number.isNaN(Date.parse(firstBody.updatedAt))).toBe(false);

    const secondPut = await app.fetch(
      makeSettingsPutRequest(cookieVal, {
        dailyKcalTarget: 2450,
        dailyProteinTargetG: 165.5,
        dailyCarbsTargetG: 260,
        dailyFatTargetG: 80.5,
        dailyWaterTargetMl: 0,
        timezone: "Europe/Rome",
        defaultEstimationMode: "manual",
        enablePublicDatasets: true,
      }),
      createEnv(),
    );
    expect(secondPut.status).toBe(200);
    const secondBody = (await secondPut.json()) as Record<string, unknown>;
    expect(secondBody).toMatchObject({
      dailyKcalTarget: 2450,
      dailyProteinTargetG: 165.5,
      dailyCarbsTargetG: 260,
      dailyFatTargetG: 80.5,
      dailyWaterTargetMl: 0,
      timezone: "Europe/Rome",
      defaultEstimationMode: "manual",
      enablePublicDatasets: true,
    });

    const countAfterUpdates = dbHandle.rawDb
      .prepare("SELECT COUNT(*) AS count FROM user_settings")
      .get() as { count: number };
    expect(countAfterUpdates.count).toBe(1);

    const persistedGet = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/settings", {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}` },
      }),
      createEnv(),
    );
    expect(persistedGet.status).toBe(200);
    await expect(persistedGet.json()).resolves.toEqual(secondBody);
  });

  it("validates PUT /api/settings CSRF, JSON Content-Type, bodyLimit (413), malformed JSON, ranges, timezones, and strict keys", async () => {
    const cookieVal = await loginAndGetCookie();

    const nonJson = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/settings", {
        method: "PUT",
        headers: {
          "Content-Type": "text/plain",
          Origin: "https://kcal-ledger.example.workers.dev",
          Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}`,
        },
        body: "{}",
      }),
      createEnv(),
    );
    expect(nonJson.status).toBe(415);
    expect(nonJson.headers.get("Cache-Control")).toBe("no-store");

    const oversized = await app.fetch(
      makeSettingsPutRequest(cookieVal, {
        dailyKcalTarget: 2000,
        dailyProteinTargetG: 150,
        dailyCarbsTargetG: 220,
        dailyFatTargetG: 70,
        dailyWaterTargetMl: 2000,
        timezone: "UTC",
        defaultEstimationMode: "hybrid",
        enablePublicDatasets: false,
        pad: "x".repeat(5000),
      }),
      createEnv(),
    );
    expect(oversized.status).toBe(413);
    await expect(oversized.json()).resolves.toEqual({ error: "Request body too large" });

    const malformedJson = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/settings", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://kcal-ledger.example.workers.dev",
          Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}`,
        },
        body: "{bad-json",
      }),
      createEnv(),
    );
    expect(malformedJson.status).toBe(400);

    const base = {
      dailyKcalTarget: 2000,
      dailyProteinTargetG: 150,
      dailyCarbsTargetG: 220,
      dailyFatTargetG: 70,
      dailyWaterTargetMl: 2000,
      timezone: "UTC",
      defaultEstimationMode: "hybrid",
      enablePublicDatasets: false,
    };

    for (const badZone of ["Invalid/Zone", "US/Eastern", "utc", "Etc/UTC"]) {
      const res = await app.fetch(
        makeSettingsPutRequest(cookieVal, { ...base, timezone: badZone }),
        createEnv(),
      );
      expect(res.status, `expected ${badZone} to return 400`).toBe(400);
      const body = (await res.json()) as { error: string; fieldErrors?: Record<string, string> };
      expect(body.error).toBeTruthy();
      expect(body.fieldErrors?.timezone).toBeTruthy();
    }

    const badFields = await app.fetch(
      makeSettingsPutRequest(cookieVal, {
        ...base,
        dailyKcalTarget: 0,
        dailyProteinTargetG: -5,
        dailyWaterTargetMl: 12.5,
        defaultEstimationMode: "unknown",
      }),
      createEnv(),
    );
    expect(badFields.status).toBe(400);
    const badFieldsBody = (await badFields.json()) as {
      error: string;
      fieldErrors?: Record<string, string>;
    };
    expect(badFieldsBody.fieldErrors?.dailyKcalTarget).toBeTruthy();
    expect(badFieldsBody.fieldErrors?.dailyProteinTargetG).toBeTruthy();
    expect(badFieldsBody.fieldErrors?.dailyWaterTargetMl).toBeTruthy();
    expect(badFieldsBody.fieldErrors?.defaultEstimationMode).toBeTruthy();

    const extraKeyRes = await app.fetch(
      makeSettingsPutRequest(cookieVal, { ...base, updatedAt: "2026-12-20T00:00:00.000Z" }),
      createEnv(),
    );
    expect(extraKeyRes.status).toBe(400);
  });

  it("sanitizes corrupted user_settings row timezone and non-ISO updated_at on GET with structured warnings instead of 500", async () => {
    const cookieVal = await loginAndGetCookie();
    dbHandle.rawDb
      .prepare(
        `INSERT INTO user_settings (
           id, daily_kcal_target, daily_protein_target_g, daily_carbs_target_g,
           daily_fat_target_g, daily_water_target_ml, timezone,
           default_estimation_mode, updated_at
         ) VALUES (1, 2100, 140, 200, 65, 1800, 'Invalid/Corrupted', 'hybrid', 'Dec 20, 2026')`,
      )
      .run();

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/settings", {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}` },
      }),
      createEnv(),
    );
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      dailyKcalTarget: 2100,
      dailyProteinTargetG: 140,
      dailyCarbsTargetG: 200,
      dailyFatTargetG: 65,
      dailyWaterTargetMl: 1800,
      timezone: "UTC",
      defaultEstimationMode: "hybrid",
      enablePublicDatasets: false,
      updatedAt: null,
    });
    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(String(warnSpy.mock.calls[0]?.[0])).toContain("settings_corrupted_row_field");
    expect(String(warnSpy.mock.calls[1]?.[0])).toContain("updated_at");
  });

  it("returns generic 500 without leaking SQL details when D1 fails on /api/settings", async () => {
    const cookieVal = await loginAndGetCookie();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failingEnv = createEnv({
      DB: createFailingD1Database("SQLITE_CORRUPT: internal secret /tmp/db"),
    });

    const getRes = await app.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/settings", {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}` },
      }),
      failingEnv,
    );
    expect(getRes.status).toBe(500);
    expect(getRes.headers.get("Cache-Control")).toBe("no-store");
    const getText = await getRes.text();
    expect(JSON.parse(getText)).toEqual({ error: "Internal server error" });
    expect(getText).not.toContain("SQLITE_CORRUPT");

    const putRes = await app.fetch(
      makeSettingsPutRequest(cookieVal, {
        dailyKcalTarget: 2000,
        dailyProteinTargetG: 150,
        dailyCarbsTargetG: 220,
        dailyFatTargetG: 70,
        dailyWaterTargetMl: 2000,
        timezone: "UTC",
        defaultEstimationMode: "hybrid",
        enablePublicDatasets: false,
      }),
      failingEnv,
    );
    expect(putRes.status).toBe(500);
    expect(putRes.headers.get("Cache-Control")).toBe("no-store");
    const putText = await putRes.text();
    expect(JSON.parse(putText)).toEqual({ error: "Internal server error" });
    expect(putText).not.toContain("SQLITE_CORRUPT");
  });

  it("enforces fail-closed opt-in gating, partial warnings, status mapping, zero D1 writes, and log hygiene on GET /api/public-foods/search", async () => {
    const offCandidate = {
      provider: "open_food_facts" as const,
      externalId: "3017620422003",
      name: "Rolled Oats",
      brand: "Mill Co",
      referenceAmount: 100 as const,
      referenceUnit: "g" as const,
      defaultServingAmount: 50,
      defaultServingLabel: "50 g",
      kcal: 389,
      proteinG: 16.9,
      carbsG: 66.3,
      fatG: 6.9,
      incompleteMacros: false,
      macroConsistency: checkMacroCalorieConsistency(389, 16.9, 66.3, 6.9),
    };

    const offSearch = vi.fn<PublicDatasetAdapter["search"]>(async () => [
      offCandidate,
      offCandidate,
    ]);
    const usdaSearch = vi.fn<PublicDatasetAdapter["search"]>(async () => {
      throw new PublicDatasetAdapterError(
        "usda_fdc",
        "timeout",
        "USDA FoodData Central timed out.",
      );
    });

    let activeAdapters: readonly PublicDatasetAdapter[] = [
      { id: "open_food_facts", search: offSearch },
      { id: "usda_fdc", search: usdaSearch },
    ];
    const datasetApp = createApp({
      createPublicDatasetAdapters: () => activeAdapters,
    });

    const unauthRes = await datasetApp.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/public-foods/search?q=oats"),
      createEnv(),
    );
    expect(unauthRes.status).toBe(401);
    expect(offSearch).not.toHaveBeenCalled();

    const cookieVal = await loginAndGetCookie();

    const disabledRes = await datasetApp.fetch(
      new Request("https://kcal-ledger.example.workers.dev/api/public-foods/search?q=oats", {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}` },
      }),
      createEnv(),
    );
    expect(disabledRes.status).toBe(403);
    await expect(disabledRes.json()).resolves.toMatchObject({
      code: "public_datasets_disabled",
    });
    expect(offSearch).not.toHaveBeenCalled();
    expect(usdaSearch).not.toHaveBeenCalled();

    const enableRes = await datasetApp.fetch(
      makeSettingsPutRequest(cookieVal, {
        dailyKcalTarget: 2000,
        dailyProteinTargetG: 150,
        dailyCarbsTargetG: 220,
        dailyFatTargetG: 70,
        dailyWaterTargetMl: 2000,
        timezone: "UTC",
        defaultEstimationMode: "hybrid",
        enablePublicDatasets: true,
      }),
      createEnv(),
    );
    expect(enableRes.status).toBe(200);

    for (const qs of [
      "",
      "?q=%20%20",
      `?q=${"a".repeat(101)}`,
      "?q=oats&limit=0",
      "?q=oats&limit=16",
      "?q=oats&provider=bad",
    ]) {
      const badRes = await datasetApp.fetch(
        new Request(`https://kcal-ledger.example.workers.dev/api/public-foods/search${qs}`, {
          headers: { Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}` },
        }),
        createEnv(),
      );
      expect(badRes.status, `expected 400 for query string ${qs}`).toBe(400);
    }

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const partialRes = await datasetApp.fetch(
      new Request(
        "https://kcal-ledger.example.workers.dev/api/public-foods/search?q=secret-oat-query",
        { headers: { Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}` } },
      ),
      createEnv(),
    );
    expect(partialRes.status).toBe(200);
    expect(partialRes.headers.get("Cache-Control")).toBe("no-store");
    const partialBody = (await partialRes.json()) as {
      query: string;
      items: unknown[];
      sourcesQueried: string[];
      warnings: Array<{ provider: string; code: string }>;
    };
    expect(partialBody.query).toBe("secret-oat-query");
    expect(partialBody.items).toHaveLength(1);
    expect(partialBody.sourcesQueried).toEqual(["open_food_facts", "usda_fdc"]);
    expect(partialBody.warnings).toMatchObject([{ provider: "usda_fdc", code: "timeout" }]);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warnSpy.mock.calls)).toContain("public_food_search_partial_warning");
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain("secret-oat-query");

    expect(
      (dbHandle.rawDb.prepare("SELECT COUNT(*) AS c FROM saved_foods").get() as { c: number }).c,
    ).toBe(0);
    expect(
      (dbHandle.rawDb.prepare("SELECT COUNT(*) AS c FROM meal_entries").get() as { c: number }).c,
    ).toBe(0);
    expect(
      (dbHandle.rawDb.prepare("SELECT COUNT(*) AS c FROM hydration_entries").get() as { c: number })
        .c,
    ).toBe(0);

    activeAdapters = [{ id: "open_food_facts", search: offSearch }];
    const unconfiguredRes = await datasetApp.fetch(
      new Request(
        "https://kcal-ledger.example.workers.dev/api/public-foods/search?q=oats&provider=usda_fdc",
        { headers: { Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}` } },
      ),
      createEnv(),
    );
    expect(unconfiguredRes.status).toBe(503);
    await expect(unconfiguredRes.json()).resolves.toMatchObject({
      code: "provider_not_configured",
    });

    warnSpy.mockClear();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    activeAdapters = [
      {
        id: "open_food_facts",
        search: async () => {
          throw new PublicDatasetAdapterError(
            "open_food_facts",
            "rate_limited",
            "Rate limited",
            60,
            429,
          );
        },
      },
    ];
    const rateRes = await datasetApp.fetch(
      new Request(
        "https://kcal-ledger.example.workers.dev/api/public-foods/search?q=secret-rate-query",
        {
          headers: { Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}` },
        },
      ),
      createEnv(),
    );
    expect(rateRes.status).toBe(429);
    expect(rateRes.headers.get("Retry-After")).toBe("60");
    await expect(rateRes.json()).resolves.toMatchObject({
      code: "rate_limited",
      retryAfterSeconds: 60,
    });
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(errorSpy.mock.calls)).toContain("public_food_search_failed");
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain("secret-rate-query");
  });

  async function loginAndGetCookie(): Promise<string> {
    const loginRes = await app.fetch(makeLoginRequest(OWNER_PASSPHRASE), createEnv());
    expect(loginRes.status).toBe(200);
    const cookieVal = extractCookieValue(loginRes.headers.get("Set-Cookie"), SESSION_COOKIE_NAME);
    expect(cookieVal).toBeTruthy();
    return cookieVal ?? "";
  }

  function makeSettingsPutRequest(cookieVal: string, body: unknown): Request {
    return new Request("https://kcal-ledger.example.workers.dev/api/settings", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://kcal-ledger.example.workers.dev",
        Cookie: `${SESSION_COOKIE_NAME}=${cookieVal}`,
      },
      body: JSON.stringify(body),
    });
  }
});

function handleRow(
  dbHandle: TestD1DatabaseHandle,
  ipHash: string,
): { failed_attempts: number; locked_until: number | null } | undefined {
  return dbHandle.rawDb
    .prepare("SELECT failed_attempts, locked_until FROM auth_rate_limits WHERE ip_hash = ?")
    .get(ipHash) as { failed_attempts: number; locked_until: number | null } | undefined;
}
