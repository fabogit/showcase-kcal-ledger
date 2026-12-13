import type { MiddlewareHandler } from "hono";
import type { AppBindings } from "../env.ts";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function isJsonContentType(rawHeader: string | undefined): boolean {
  if (!rawHeader) {
    return false;
  }
  const mediaType = rawHeader.split(";")[0]?.trim().toLowerCase();
  return mediaType === "application/json";
}

function matchesExpectedOrigin(rawUrl: string, expectedOrigin: string): boolean {
  try {
    return new URL(rawUrl).origin === expectedOrigin;
  } catch {
    return false;
  }
}

/**
 * Enforces fail-closed same-origin CSRF checks and strict JSON Content-Type on mutating API routes.
 */
export const csrfGuard: MiddlewareHandler<{ Bindings: AppBindings }> = async (c, next) => {
  if (SAFE_METHODS.has(c.req.method.toUpperCase())) {
    await next();
    return;
  }

  if (!isJsonContentType(c.req.header("Content-Type"))) {
    return c.json({ error: "Content-Type must be application/json" }, 415);
  }

  const origin = c.req.header("Origin");
  const secFetchSite = c.req.header("Sec-Fetch-Site");
  const referer = c.req.header("Referer");

  if (!origin && !secFetchSite && !referer) {
    return c.json({ error: "Forbidden" }, 403);
  }

  if (secFetchSite) {
    const normalizedSite = secFetchSite.trim().toLowerCase();
    if (normalizedSite !== "same-origin") {
      return c.json({ error: "Forbidden" }, 403);
    }
  }

  const expectedOrigin = new URL(c.req.url).origin;

  if (origin && origin !== expectedOrigin) {
    return c.json({ error: "Forbidden" }, 403);
  }

  if (!origin && referer && !matchesExpectedOrigin(referer, expectedOrigin)) {
    return c.json({ error: "Forbidden" }, 403);
  }

  await next();
};
