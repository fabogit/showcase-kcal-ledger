import { drizzle } from "drizzle-orm/d1";
import { schema } from "./schema.ts";

/**
 * Creates a typed Drizzle ORM client over a Cloudflare D1 database binding.
 */
export function createDb(db: D1Database) {
  return drizzle(db, { schema });
}

export type AppDb = ReturnType<typeof createDb>;
