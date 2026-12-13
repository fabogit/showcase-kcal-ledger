import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { createTestD1Database, type TestD1DatabaseHandle } from "../test/sqliteD1.ts";
import {
  claimRateLimitSlot,
  GLOBAL_BUCKET_KEY,
  GLOBAL_MAX_ATTEMPTS,
  IP_MAX_ATTEMPTS,
  LOCKOUT_SECONDS,
  releaseRateLimitOnSuccess,
  WINDOW_SECONDS,
} from "./rateLimit.ts";

describe("atomic D1 rate limiter seam", () => {
  let handle: TestD1DatabaseHandle;

  beforeEach(() => {
    handle = createTestD1Database();
  });

  afterEach(() => {
    handle.close();
  });

  it("allows per-IP attempts 1 through 5 (evaluating the 5th boundary slot) and locks on 6th+", async () => {
    const now = 1_700_000_000;
    const ipHash = "ip-hash-1";

    for (let attempt = 1; attempt < IP_MAX_ATTEMPTS; attempt += 1) {
      const claim = await claimRateLimitSlot(handle.db, ipHash, now + attempt);
      expect(claim).toEqual({
        allowed: true,
        trippedLockout: false,
        retryAfterSeconds: 0,
      });
    }

    // 5th attempt claims the boundary slot so PBKDF2 still runs; if it fails, lockout is already armed.
    const fifthClaim = await claimRateLimitSlot(handle.db, ipHash, now + 5);
    expect(fifthClaim).toEqual({
      allowed: true,
      trippedLockout: true,
      retryAfterSeconds: LOCKOUT_SECONDS,
    });

    // 6th attempt is already locked before PBKDF2 and must not extend locked_until or increment failed_attempts.
    const sixthClaim = await claimRateLimitSlot(handle.db, ipHash, now + 25);
    expect(sixthClaim).toEqual({
      allowed: false,
      trippedLockout: false,
      retryAfterSeconds: LOCKOUT_SECONDS - 20,
    });

    const row = handle.rawDb
      .prepare("SELECT failed_attempts, locked_until FROM auth_rate_limits WHERE ip_hash = ?")
      .get(ipHash) as { failed_attempts: number; locked_until: number };
    expect(row.failed_attempts).toBe(IP_MAX_ATTEMPTS);
    expect(row.locked_until).toBe(now + 5 + LOCKOUT_SECONDS);
  });

  it("resets unlocked window after 15 minutes and resets lockout only after locked_until expires", async () => {
    const t0 = 1_700_000_000;
    const ipHash = "ip-window-test";

    await claimRateLimitSlot(handle.db, ipHash, t0);
    await claimRateLimitSlot(handle.db, ipHash, t0 + 100);

    // Exactly 15 minutes after first failure resets unlocked counter back to 1.
    await claimRateLimitSlot(handle.db, ipHash, t0 + WINDOW_SECONDS);
    const resetRow = handle.rawDb
      .prepare("SELECT failed_attempts, first_failed_at FROM auth_rate_limits WHERE ip_hash = ?")
      .get(ipHash) as { failed_attempts: number; first_failed_at: number };
    expect(resetRow.failed_attempts).toBe(1);
    expect(resetRow.first_failed_at).toBe(t0 + WINDOW_SECONDS);

    // Trigger lockout on attempt 5 at t1 = t0 + WINDOW_SECONDS + 40.
    for (let i = 2; i <= IP_MAX_ATTEMPTS; i += 1) {
      await claimRateLimitSlot(handle.db, ipHash, t0 + WINDOW_SECONDS + i * 10);
    }
    const lockedUntil = t0 + WINDOW_SECONDS + 50 + LOCKOUT_SECONDS;

    // 1 second before lockout expires -> still blocked.
    const stillLocked = await claimRateLimitSlot(handle.db, ipHash, lockedUntil - 1);
    expect(stillLocked).toEqual({
      allowed: false,
      trippedLockout: false,
      retryAfterSeconds: 1,
    });

    // At exact lockout expiry -> allowed again with counter reset to 1.
    const unlocked = await claimRateLimitSlot(handle.db, ipHash, lockedUntil);
    expect(unlocked).toEqual({
      allowed: true,
      trippedLockout: false,
      retryAfterSeconds: 0,
    });
  });

  it("enforces the global __global__ bucket at 20 attempts across IPs without polluting new IPs once locked", async () => {
    const now = 1_700_000_000;

    // 5 distinct IPs x 4 attempts = 20 global attempts (each IP stays under its 5-attempt limit).
    for (let ipIndex = 0; ipIndex < 5; ipIndex += 1) {
      for (let attempt = 1; attempt <= 4; attempt += 1) {
        const isTwentieth = ipIndex === 4 && attempt === 4;
        const claim = await claimRateLimitSlot(
          handle.db,
          `ip-${ipIndex}`,
          now + ipIndex * 10 + attempt,
        );
        expect(claim.allowed).toBe(true);
        expect(claim.trippedLockout).toBe(isTwentieth);
      }
    }

    // 21st attempt from a brand-new 6th IP is blocked globally and refunded so ip-5 has no phantom failure.
    const blockedGlobal = await claimRateLimitSlot(handle.db, "ip-5", now + 60);
    expect(blockedGlobal.allowed).toBe(false);
    expect(blockedGlobal.retryAfterSeconds).toBeGreaterThan(0);

    const ip5Row = handle.rawDb
      .prepare("SELECT failed_attempts FROM auth_rate_limits WHERE ip_hash = ?")
      .get("ip-5") as { failed_attempts: number } | undefined;
    expect(ip5Row?.failed_attempts ?? 0).toBe(0);
  });

  it("does not mutate __global__ at 19/20 and returns exact remaining Retry-After when IP is locked with 10s left", async () => {
    const now = 1_700_000_000;
    const ipHash = "locked-ip-10s";

    await handle.db
      .prepare(
        "INSERT INTO auth_rate_limits (ip_hash, failed_attempts, first_failed_at, locked_until) VALUES (?, ?, ?, ?), (?, ?, ?, ?)",
      )
      .bind(ipHash, IP_MAX_ATTEMPTS, now - 890, now + 10, GLOBAL_BUCKET_KEY, 19, now - 100, null)
      .run();

    const claim = await claimRateLimitSlot(handle.db, ipHash, now);
    expect(claim).toEqual({
      allowed: false,
      trippedLockout: false,
      retryAfterSeconds: 10,
    });

    const globalRow = handle.rawDb
      .prepare("SELECT failed_attempts, locked_until FROM auth_rate_limits WHERE ip_hash = ?")
      .get(GLOBAL_BUCKET_KEY) as { failed_attempts: number; locked_until: number | null };
    expect(globalRow).toEqual({ failed_attempts: 19, locked_until: null });
  });

  it("does not mutate IP at 4/5 and returns exact remaining Retry-After when __global__ is locked with 10s left", async () => {
    const now = 1_700_000_000;
    const ipHash = "ip-4-of-5";

    await handle.db
      .prepare(
        "INSERT INTO auth_rate_limits (ip_hash, failed_attempts, first_failed_at, locked_until) VALUES (?, ?, ?, ?), (?, ?, ?, ?)",
      )
      .bind(ipHash, 4, now - 100, null, GLOBAL_BUCKET_KEY, GLOBAL_MAX_ATTEMPTS, now - 890, now + 10)
      .run();

    const claim = await claimRateLimitSlot(handle.db, ipHash, now);
    expect(claim).toEqual({
      allowed: false,
      trippedLockout: false,
      retryAfterSeconds: 10,
    });

    const ipRow = handle.rawDb
      .prepare("SELECT failed_attempts, locked_until FROM auth_rate_limits WHERE ip_hash = ?")
      .get(ipHash) as { failed_attempts: number; locked_until: number | null };
    expect(ipRow).toEqual({ failed_attempts: 4, locked_until: null });
  });

  it("releases IP bucket and decrements __global__ cleanly on valid login, keeping global lockout active if count stays >= 20", async () => {
    const now = 1_700_000_000;

    // 1) Boundary 20th attempt succeeds -> IP bucket deleted, __global__ drops 20 -> 19 and unlocks.
    for (let ipIndex = 0; ipIndex < 5; ipIndex += 1) {
      for (let attempt = 1; attempt <= 4; attempt += 1) {
        await claimRateLimitSlot(handle.db, `ip-${ipIndex}`, now);
      }
    }
    await releaseRateLimitOnSuccess(handle.db, "ip-4");

    const ip4Row = handle.rawDb
      .prepare("SELECT * FROM auth_rate_limits WHERE ip_hash = ?")
      .get("ip-4");
    expect(ip4Row).toBeUndefined();

    const globalAfterRelease = handle.rawDb
      .prepare("SELECT failed_attempts, locked_until FROM auth_rate_limits WHERE ip_hash = ?")
      .get(GLOBAL_BUCKET_KEY) as { failed_attempts: number; locked_until: number | null };
    expect(globalAfterRelease.failed_attempts).toBe(GLOBAL_MAX_ATTEMPTS - 1);
    expect(globalAfterRelease.locked_until).toBeNull();

    // 2) Floor at 0 when releasing on a fresh DB without prior failures.
    await releaseRateLimitOnSuccess(handle.db, "never-failed");
    await handle.db
      .prepare(
        "INSERT OR REPLACE INTO auth_rate_limits (ip_hash, failed_attempts, first_failed_at, locked_until) VALUES (?, 0, ?, NULL)",
      )
      .bind(GLOBAL_BUCKET_KEY, now)
      .run();
    await releaseRateLimitOnSuccess(handle.db, "never-failed");
    const floorRow = handle.rawDb
      .prepare("SELECT failed_attempts FROM auth_rate_limits WHERE ip_hash = ?")
      .get(GLOBAL_BUCKET_KEY) as { failed_attempts: number };
    expect(floorRow.failed_attempts).toBe(0);

    // 3) If __global__ is >= 21 with an active lockout, a single release drops it to >= 20 and preserves locked_until.
    const lockoutTs = now + LOCKOUT_SECONDS;
    await handle.db
      .prepare(
        "INSERT OR REPLACE INTO auth_rate_limits (ip_hash, failed_attempts, first_failed_at, locked_until) VALUES (?, ?, ?, ?)",
      )
      .bind(GLOBAL_BUCKET_KEY, GLOBAL_MAX_ATTEMPTS + 1, now, lockoutTs)
      .run();
    await releaseRateLimitOnSuccess(handle.db, "ip-0");
    const stillLockedGlobal = handle.rawDb
      .prepare("SELECT failed_attempts, locked_until FROM auth_rate_limits WHERE ip_hash = ?")
      .get(GLOBAL_BUCKET_KEY) as { failed_attempts: number; locked_until: number | null };
    expect(stillLockedGlobal.failed_attempts).toBe(GLOBAL_MAX_ATTEMPTS);
    expect(stillLockedGlobal.locked_until).toBe(lockoutTs);
  });

  it("resists concurrent bursts (12 parallel claims allow strictly 5 slots and reject 7)", async () => {
    const now = 1_700_000_000;
    const ipHash = "concurrent-ip";

    const claims = await Promise.all(
      Array.from({ length: 12 }, () => claimRateLimitSlot(handle.db, ipHash, now)),
    );

    const allowedClaims = claims.filter((c) => c.allowed);
    const blockedClaims = claims.filter((c) => !c.allowed);
    const boundaryClaims = allowedClaims.filter((c) => c.trippedLockout);

    expect(allowedClaims).toHaveLength(IP_MAX_ATTEMPTS);
    expect(blockedClaims).toHaveLength(12 - IP_MAX_ATTEMPTS);
    expect(boundaryClaims).toHaveLength(1);
  });

  it("rolls back the entire SQLite batch transaction if any statement fails", async () => {
    const now = 1_700_000_000;
    await expect(
      handle.db.batch([
        handle.db
          .prepare(
            "INSERT INTO auth_rate_limits (ip_hash, failed_attempts, first_failed_at, locked_until) VALUES (?, 1, ?, NULL)",
          )
          .bind("tx-test", now),
        handle.db
          .prepare(
            "INSERT INTO auth_rate_limits (ip_hash, failed_attempts, first_failed_at, locked_until) VALUES (?, -1, ?, NULL)",
          )
          .bind("tx-fail", now),
      ]),
    ).rejects.toThrow(/CHECK constraint failed/i);

    const row = handle.rawDb
      .prepare("SELECT * FROM auth_rate_limits WHERE ip_hash = ?")
      .get("tx-test");
    expect(row).toBeUndefined();
  });
});
