import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AppBindings } from "../env.ts";
import {
  base64UrlToBytes,
  bytesToBase64Url,
  importHmacSha256Key,
  isLocalHttpRequest,
} from "./encoding.ts";

export const SESSION_COOKIE_NAME = "kcal_ledger_session";
export const SESSION_TTL_SECONDS = 14 * 24 * 60 * 60;
const FUTURE_CLOCK_SKEW_SECONDS = 60;
const SESSION_VERSION = "v1";
const SESSION_DOMAIN_PREFIX = "kcal-ledger:session:v1:";
const STRICT_DIGITS_RE = /^\d+$/;

function getBaseCookieOptions(requestUrl: string) {
  return {
    httpOnly: true,
    path: "/",
    sameSite: "Strict" as const,
    secure: !isLocalHttpRequest(requestUrl),
  };
}

function isValidSessionPayload(payload: string, nowSec: number): boolean {
  const parts = payload.split(".");
  if (parts.length !== 4) {
    return false;
  }
  const [version, iatRaw, expRaw, tokenId] = parts;
  if (
    version !== SESSION_VERSION ||
    !tokenId ||
    !STRICT_DIGITS_RE.test(iatRaw) ||
    !STRICT_DIGITS_RE.test(expRaw)
  ) {
    return false;
  }
  const iatSec = Number.parseInt(iatRaw, 10);
  const expSec = Number.parseInt(expRaw, 10);
  if (!Number.isSafeInteger(iatSec) || !Number.isSafeInteger(expSec)) {
    return false;
  }
  if (expSec - iatSec !== SESSION_TTL_SECONDS) {
    return false;
  }
  return iatSec <= nowSec + FUTURE_CLOCK_SKEW_SECONDS && nowSec < expSec;
}

/**
 * Creates a stateless domain-separated HMAC-SHA256 session token with a fixed 14-day TTL.
 */
export async function createSessionToken(
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<string> {
  const expSec = nowSec + SESSION_TTL_SECONDS;
  const payload = `${SESSION_VERSION}.${nowSec}.${expSec}.${crypto.randomUUID()}`;
  const key = await importHmacSha256Key(secret, ["sign"]);
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${SESSION_DOMAIN_PREFIX}${payload}`),
  );
  return `${payload}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

/**
 * Verifies a stateless session token using Web Crypto HMAC-SHA256 verification.
 */
export async function verifySessionToken(
  token: string,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const lastDot = token.lastIndexOf(".");
  if (lastDot <= 0) {
    return false;
  }
  const payload = token.slice(0, lastDot);
  const sigEncoded = token.slice(lastDot + 1);
  if (!isValidSessionPayload(payload, nowSec)) {
    return false;
  }
  const sigBytes = base64UrlToBytes(sigEncoded);
  if (!sigBytes || sigBytes.byteLength !== 32) {
    return false;
  }
  const key = await importHmacSha256Key(secret, ["verify"]);
  return crypto.subtle.verify(
    "HMAC",
    key,
    sigBytes as BufferSource,
    new TextEncoder().encode(`${SESSION_DOMAIN_PREFIX}${payload}`),
  );
}

/**
 * Issues the signed HttpOnly session cookie for the authenticated Owner.
 */
export async function issueOwnerSession(
  c: Context<{ Bindings: AppBindings }>,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<void> {
  const token = await createSessionToken(secret, nowSec);
  setCookie(c, SESSION_COOKIE_NAME, token, {
    ...getBaseCookieOptions(c.req.url),
    maxAge: SESSION_TTL_SECONDS,
  });
}

/**
 * Verifies the Owner session cookie from the incoming request.
 */
export async function verifyOwnerSession(
  c: Context<{ Bindings: AppBindings }>,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const token = getCookie(c, SESSION_COOKIE_NAME);
  if (typeof token !== "string" || token.length === 0) {
    return false;
  }
  return verifySessionToken(token, secret, nowSec);
}

/**
 * Clears the Owner session cookie with matching security attributes.
 */
export function clearOwnerSession(c: Context<{ Bindings: AppBindings }>): void {
  deleteCookie(c, SESSION_COOKIE_NAME, getBaseCookieOptions(c.req.url));
}
