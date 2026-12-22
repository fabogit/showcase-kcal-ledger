---
status: accepted
---

# Drizzle ORM (`drizzle-orm/d1`) Typed Query Layer Over Wrangler-Managed D1 Migrations

Kcal Ledger adopts `drizzle-orm` (`drizzle-orm/d1`) strictly as a typed SQL-first query layer over Cloudflare D1 across `worker/settings.ts`, `worker/diary.ts`, and `worker/hydration.ts`, executed ahead of Issue `#6` (`saved_foods`) while keeping Wrangler-applied `migrations/*.sql` as the sole DDL source of truth.

## Considered Options

- **Drizzle ORM (`drizzle-orm/d1`) as typed query layer (chosen):** Provides a first-party D1 adapter with `db.batch()` support, adds only ~3% of the Cloudflare Workers Free Tier compressed size limit (3 MB), passes TypeScript `7.0.2` and `oxlint-tsgolint` cleanly with zero suppression directives, and leaves `migrations/*.sql` completely untouched.
- **Raw D1 + typed micro-helpers:** Zero runtime dependencies, but preserves repetitive SQL string/parameter assembly and manual row-column drift risk across four CRUD modules (`settings`, `diary`, `hydration`, and upcoming `saved_foods`).
- **Kysely (`kysely` + `kysely-d1`):** Pure query builder with strong typing, but relies on a community D1 dialect and requires manual `.compile()` plumbing for `db.batch()`.
- **Prisma (`@prisma/adapter-d1`) / Node-first ORMs (TypeORM, Sequelize, MikroORM):** Too heavy for Cloudflare Workers Free Tier compressed bundle limits or incompatible with V8 isolates and expressive SQLite `CHECK` / `RETURNING` constraints.

## Consequences

- `migrations/*.sql` (applied by Wrangler) remains the sole DDL source of truth; `drizzle-kit` is intentionally not installed and must never generate, overwrite, or weaken SQL migrations.
- `worker/db/schema.test.ts` enforces automated structural parity (`PRAGMA table_info`, `PRAGMA index_list`, `PRAGMA index_info`, and `PRAGMA foreign_key_list`) between `worker/db/schema.ts` and the migrated SQLite schema; expressive SQLite `CHECK` expressions remain verified directly in `worker/test/sqliteD1.test.ts`.
- `worker/auth/rateLimit.ts` remains an explicit raw parameterized SQL exception inside `db.batch()` to preserve single-statement cross-bucket atomicity under concurrent requests.
- Runtime row validation and sanitization (`parseMealEntryRow`, `parseHydrationEntryRow`, `sanitizeUserSettingsRow`) remain mandatory; `worker/db/schema.ts` uses plain `integer`, `real`, and `text` columns without custom `mode` coercions so corrupted persisted rows pass directly into the runtime validators.
- `DrizzleQueryError` wraps underlying SQLite errors in `.cause` (downstream Issue `#6` must unwrap both `error` and `error.cause` when mapping `UNIQUE` / `FOREIGN KEY` constraint failures to `409` / `400`).
- `SQLiteD1Session.batch()` in `drizzle-orm@0.45.4` uses object-mode D1 batch results (`d1ToRawMapping`) and lacks an empty-row guard in `mapGetResult`; future `JOIN` queries placed inside `db.batch()` must alias colliding column names explicitly, and `.get()` must not be placed inside `db.batch()`.
