import { z } from "zod";
import { isValidIsoDate } from "./nutrition.ts";

export const ENTRY_ID_MAX = 128;
export const CLIENT_REQUEST_ID_MAX = 128;

export const IsoDateSchema = z
  .string({ error: "Date must be in YYYY-MM-DD format." })
  .refine(isValidIsoDate, "Enter a valid calendar date in YYYY-MM-DD format.");

/**
 * Builds a strict entry ID schema rejecting empty strings, whitespace, and oversized keys.
 */
export function createEntryIdSchema(label: string) {
  return z
    .string({ error: `${label} ID is required.` })
    .trim()
    .min(1, `${label} ID is required.`)
    .max(ENTRY_ID_MAX, `${label} ID must be at most ${ENTRY_ID_MAX} characters.`)
    .refine((value) => !/\s/.test(value), `${label} ID cannot contain whitespace.`);
}

export const ClientRequestIdSchema = z
  .string({ error: "Client request ID is required." })
  .trim()
  .min(1, "Client request ID is required.")
  .max(
    CLIENT_REQUEST_ID_MAX,
    `Client request ID must be at most ${CLIENT_REQUEST_ID_MAX} characters.`,
  );

/**
 * Canonicalizes a valid ISO-8601 timestamp to fixed-width UTC milliseconds (.sssZ)
 * so SQLite ASCII lexicographical ordering matches chronological ordering.
 */
export function canonicalizeIsoDateTime(value: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

export interface TimestampedEntryLike {
  loggedAt: string;
  createdAt: string;
  id: string;
}

/**
 * Deterministic comparator matching SQL ORDER BY logged_at ASC, created_at ASC, id ASC.
 */
export function compareTimestampedEntries(
  a: TimestampedEntryLike,
  b: TimestampedEntryLike,
): number {
  if (a.loggedAt !== b.loggedAt) {
    return a.loggedAt < b.loggedAt ? -1 : 1;
  }
  if (a.createdAt !== b.createdAt) {
    return a.createdAt < b.createdAt ? -1 : 1;
  }
  if (a.id !== b.id) {
    return a.id < b.id ? -1 : 1;
  }
  return 0;
}
