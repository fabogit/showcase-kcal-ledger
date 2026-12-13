export const IP_MAX_ATTEMPTS = 5;
export const GLOBAL_MAX_ATTEMPTS = 20;
export const GLOBAL_BUCKET_KEY = "__global__";
export const WINDOW_SECONDS = 15 * 60;
export const LOCKOUT_SECONDS = 15 * 60;

interface ClaimedRow {
  failed_attempts: number;
  first_failed_at: number;
  locked_until: number | null;
}

interface LockedLookupRow {
  ip_hash: string;
  locked_until: number | null;
}

export interface RateLimitClaimResult {
  allowed: boolean;
  trippedLockout: boolean;
  retryAfterSeconds: number;
}

const ATOMIC_CLAIM_SQL = `
INSERT INTO auth_rate_limits (ip_hash, failed_attempts, first_failed_at, locked_until)
VALUES (?1, 1, ?2, CASE WHEN 1 >= ?3 THEN ?2 + ?4 ELSE NULL END)
ON CONFLICT(ip_hash) DO UPDATE SET
  first_failed_at = CASE
    WHEN auth_rate_limits.failed_attempts = 0
      OR (?2 - auth_rate_limits.first_failed_at) >= ?5
      OR (auth_rate_limits.locked_until IS NOT NULL AND auth_rate_limits.locked_until <= ?2)
    THEN ?2
    ELSE auth_rate_limits.first_failed_at
  END,
  failed_attempts = CASE
    WHEN auth_rate_limits.failed_attempts = 0
      OR (?2 - auth_rate_limits.first_failed_at) >= ?5
      OR (auth_rate_limits.locked_until IS NOT NULL AND auth_rate_limits.locked_until <= ?2)
    THEN 1
    ELSE auth_rate_limits.failed_attempts + 1
  END,
  locked_until = CASE
    WHEN (
      CASE
        WHEN auth_rate_limits.failed_attempts = 0
          OR (?2 - auth_rate_limits.first_failed_at) >= ?5
          OR (auth_rate_limits.locked_until IS NOT NULL AND auth_rate_limits.locked_until <= ?2)
        THEN 1
        ELSE auth_rate_limits.failed_attempts + 1
      END
    ) >= ?3
    THEN ?2 + ?4
    ELSE NULL
  END
WHERE auth_rate_limits.locked_until IS NULL OR auth_rate_limits.locked_until <= ?2
RETURNING failed_attempts, first_failed_at, locked_until
`;

const DECREMENT_BUCKET_SQL = `
UPDATE auth_rate_limits
SET
  failed_attempts = MAX(0, failed_attempts - 1),
  locked_until = CASE
    WHEN MAX(0, failed_attempts - 1) < ?2 THEN NULL
    ELSE locked_until
  END
WHERE ip_hash = ?1
`;

const DELETE_EMPTY_BUCKET_SQL = `
DELETE FROM auth_rate_limits
WHERE ip_hash = ?1 AND failed_attempts = 0 AND locked_until IS NULL
`;

function computeRetryAfter(lockedUntil: number | null, nowSec: number): number {
  if (lockedUntil === null || lockedUntil <= nowSec) {
    return 0;
  }
  return Math.max(1, lockedUntil - nowSec);
}

/**
 * Atomically pre-claims one attempt slot in both the per-IP and global rate-limit buckets.
 * Allows the 5th IP / 20th global boundary attempt through for PBKDF2 evaluation,
 * while rejecting already-locked requests without running PBKDF2 or mutating locked buckets.
 */
export async function claimRateLimitSlot(
  db: D1Database,
  ipHash: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<RateLimitClaimResult> {
  if (ipHash === GLOBAL_BUCKET_KEY) {
    throw new Error("ipHash must not collide with global rate-limit key");
  }

  const ipClaimStmt = db
    .prepare(ATOMIC_CLAIM_SQL)
    .bind(ipHash, nowSec, IP_MAX_ATTEMPTS, LOCKOUT_SECONDS, WINDOW_SECONDS);
  const globalClaimStmt = db
    .prepare(ATOMIC_CLAIM_SQL)
    .bind(GLOBAL_BUCKET_KEY, nowSec, GLOBAL_MAX_ATTEMPTS, LOCKOUT_SECONDS, WINDOW_SECONDS);
  const lockedLookupStmt = db
    .prepare("SELECT ip_hash, locked_until FROM auth_rate_limits WHERE ip_hash IN (?1, ?2)")
    .bind(ipHash, GLOBAL_BUCKET_KEY);

  const [ipResult, globalResult, lookupResult] = await db.batch<ClaimedRow | LockedLookupRow>([
    ipClaimStmt,
    globalClaimStmt,
    lockedLookupStmt,
  ]);

  const ipClaimed = ipResult.results[0] as ClaimedRow | undefined;
  const globalClaimed = globalResult.results[0] as ClaimedRow | undefined;

  if (ipClaimed && globalClaimed) {
    const ipRetry = computeRetryAfter(ipClaimed.locked_until, nowSec);
    const globalRetry = computeRetryAfter(globalClaimed.locked_until, nowSec);
    return {
      allowed: true,
      trippedLockout: ipRetry > 0 || globalRetry > 0,
      retryAfterSeconds: Math.max(ipRetry, globalRetry),
    };
  }

  // One bucket was already locked before this request; refund the other claimed bucket if any.
  if (ipClaimed && !globalClaimed) {
    await db.batch([
      db.prepare(DECREMENT_BUCKET_SQL).bind(ipHash, IP_MAX_ATTEMPTS),
      db.prepare(DELETE_EMPTY_BUCKET_SQL).bind(ipHash),
    ]);
  } else if (globalClaimed && !ipClaimed) {
    await db.batch([
      db.prepare(DECREMENT_BUCKET_SQL).bind(GLOBAL_BUCKET_KEY, GLOBAL_MAX_ATTEMPTS),
      db.prepare(DELETE_EMPTY_BUCKET_SQL).bind(GLOBAL_BUCKET_KEY),
    ]);
  }

  const lockedRows = lookupResult.results as LockedLookupRow[];
  let maxRetry = 0;
  for (const row of lockedRows) {
    maxRetry = Math.max(maxRetry, computeRetryAfter(row.locked_until, nowSec));
  }

  return {
    allowed: false,
    trippedLockout: false,
    retryAfterSeconds: maxRetry > 0 ? maxRetry : LOCKOUT_SECONDS,
  };
}

/**
 * Releases the IP bucket and atomically decrements the global counter (floored at 0)
 * after a valid Owner Passphrase login, clearing global lockout only below threshold.
 */
export async function releaseRateLimitOnSuccess(db: D1Database, ipHash: string): Promise<void> {
  if (ipHash === GLOBAL_BUCKET_KEY) {
    throw new Error("ipHash must not collide with global rate-limit key");
  }

  await db.batch([
    db.prepare("DELETE FROM auth_rate_limits WHERE ip_hash = ?1").bind(ipHash),
    db.prepare(DECREMENT_BUCKET_SQL).bind(GLOBAL_BUCKET_KEY, GLOBAL_MAX_ATTEMPTS),
  ]);
}
