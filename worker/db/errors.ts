const MAX_CAUSE_DEPTH = 8;

const UNIQUE_CONSTRAINT_PATTERN = /UNIQUE constraint failed/i;
const FOREIGN_KEY_CONSTRAINT_PATTERN = /FOREIGN KEY constraint failed/i;
const CHECK_CONSTRAINT_PATTERN = /CHECK constraint failed/i;

/**
 * Walks an error and its .cause chain (with cycle protection and bounded depth)
 * to match SQLite constraint messages wrapped inside DrizzleQueryError.
 */
export function matchesSqliteError(error: unknown, pattern: RegExp): boolean {
  const visited = new Set<unknown>();
  let current: unknown = error;
  let depth = 0;

  while (current !== null && current !== undefined && depth < MAX_CAUSE_DEPTH) {
    if (visited.has(current)) {
      return false;
    }
    visited.add(current);

    if (typeof current === "object") {
      if (
        "message" in current &&
        typeof current.message === "string" &&
        pattern.test(current.message)
      ) {
        return true;
      }
      current = "cause" in current ? current.cause : undefined;
      depth += 1;
      continue;
    }

    if (typeof current === "string" && pattern.test(current)) {
      return true;
    }
    return false;
  }

  return false;
}

/**
 * Returns true when an error or any error in its .cause chain reports a SQLite UNIQUE failure.
 */
export function isUniqueConstraintError(error: unknown): boolean {
  return matchesSqliteError(error, UNIQUE_CONSTRAINT_PATTERN);
}

/**
 * Returns true when an error or any error in its .cause chain reports a SQLite FOREIGN KEY failure.
 */
export function isForeignKeyConstraintError(error: unknown): boolean {
  return matchesSqliteError(error, FOREIGN_KEY_CONSTRAINT_PATTERN);
}

/**
 * Returns true when an error or any error in its .cause chain reports a SQLite CHECK failure.
 */
export function isCheckConstraintError(error: unknown): boolean {
  return matchesSqliteError(error, CHECK_CONSTRAINT_PATTERN);
}
