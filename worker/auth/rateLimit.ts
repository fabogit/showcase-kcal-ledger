export const IP_MAX_ATTEMPTS = 5;
export const GLOBAL_MAX_ATTEMPTS = 20;
export const GLOBAL_BUCKET_KEY = "__global__";
export const WINDOW_SECONDS = 15 * 60;
export const LOCKOUT_SECONDS = 15 * 60;

interface ClaimedRow {
  ip_hash: string;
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

// Single-statement atomic cross-bucket claim: SQLite materializes the SELECT before writing,
// so if either bucket is already locked (locked_until > nowSec), 0 rows insert or update.
const ATOMIC_CROSS_BUCKET_CLAIM_SQL = `
INSERT INTO auth_rate_limits (ip_hash, failed_attempts, first_failed_at, locked_until)
SELECT bucket_key, 1, ?3, CASE WHEN 1 >= bucket_limit THEN ?3 + ?6 ELSE NULL END
FROM (
  SELECT ?1 AS bucket_key, ?4 AS bucket_limit
  UNION ALL
  SELECT ?2 AS bucket_key, ?5 AS bucket_limit
)
WHERE NOT EXISTS (
  SELECT 1 FROM auth_rate_limits
  WHERE ip_hash IN (?1, ?2)
    AND locked_until IS NOT NULL
    AND locked_until > ?3
)
ON CONFLICT(ip_hash) DO UPDATE SET
  first_failed_at = CASE
    WHEN auth_rate_limits.failed_attempts = 0
      OR (?3 - auth_rate_limits.first_failed_at) >= ?7
      OR (auth_rate_limits.locked_until IS NOT NULL AND auth_rate_limits.locked_until <= ?3)
    THEN ?3
    ELSE auth_rate_limits.first_failed_at
  END,
  failed_attempts = CASE
    WHEN auth_rate_limits.failed_attempts = 0
      OR (?3 - auth_rate_limits.first_failed_at) >= ?7
      OR (auth_rate_limits.locked_until IS NOT NULL AND auth_rate_limits.locked_until <= ?3)
    THEN 1
    ELSE auth_rate_limits.failed_attempts + 1
  END,
  locked_until = CASE
    WHEN (
      CASE
        WHEN auth_rate_limits.failed_attempts = 0
          OR (?3 - auth_rate_limits.first_failed_at) >= ?7
          OR (auth_rate_limits.locked_until IS NOT NULL AND auth_rate_limits.locked_until <= ?3)
        THEN 1
        ELSE auth_rate_limits.failed_attempts + 1
      END
    ) >= (CASE WHEN auth_rate_limits.ip_hash = ?2 THEN ?5 ELSE ?4 END)
    THEN ?3 + ?6
    ELSE NULL
  END
RETURNING ip_hash, failed_attempts, first_failed_at, locked_until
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

function computeRetryAfter(lockedUntil: number | null, nowSec: number): number {
  if (lockedUntil === null || lockedUntil <= nowSec) {
    return 0;
  }
  return Math.max(1, lockedUntil - nowSec);
}

/**
 * Atomically pre-claims one attempt slot in both the per-IP and global rate-limit buckets.
 * Allows the 5th IP / 20th global boundary attempt through for PBKDF2 evaluation,
 * while rejecting already-locked requests in a single SQL statement without mutating either bucket.
 */
export async function claimRateLimitSlot(
  db: D1Database,
  ipHash: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<RateLimitClaimResult> {
  if (ipHash === GLOBAL_BUCKET_KEY) {
    throw new Error("ipHash must not collide with global rate-limit key");
  }

  const claimStmt = db
    .prepare(ATOMIC_CROSS_BUCKET_CLAIM_SQL)
    .bind(
      ipHash,
      GLOBAL_BUCKET_KEY,
      nowSec,
      IP_MAX_ATTEMPTS,
      GLOBAL_MAX_ATTEMPTS,
      LOCKOUT_SECONDS,
      WINDOW_SECONDS,
    );
  const lockedLookupStmt = db
    .prepare("SELECT ip_hash, locked_until FROM auth_rate_limits WHERE ip_hash IN (?1, ?2)")
    .bind(ipHash, GLOBAL_BUCKET_KEY);

  const [claimResult, lookupResult] = await db.batch<ClaimedRow | LockedLookupRow>([
    claimStmt,
    lockedLookupStmt,
  ]);

  const claimedRows = claimResult.results as ClaimedRow[];
  if (claimedRows.length === 2) {
    let maxRetry = 0;
    for (const row of claimedRows) {
      maxRetry = Math.max(maxRetry, computeRetryAfter(row.locked_until, nowSec));
    }
    return {
      allowed: true,
      trippedLockout: maxRetry > 0,
      retryAfterSeconds: maxRetry,
    };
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
