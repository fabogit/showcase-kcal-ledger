import type { MiddlewareHandler } from "hono";
import { verifyOwnerSession } from "../auth/session.ts";
import { getConfiguredAuthSecrets, type AppBindings } from "../env.ts";

/**
 * Rejects any request without configured server auth secrets (503) or a valid Owner session cookie (401).
 */
export const requireOwner: MiddlewareHandler<{
  Bindings: AppBindings;
}> = async (c, next) => {
  const secrets = getConfiguredAuthSecrets(c.env);
  if (!secrets) {
    return c.json({ error: "Server authentication is not configured" }, 503);
  }

  const isValid = await verifyOwnerSession(c, secrets.sessionSecret);
  if (!isValid) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  await next();
};
