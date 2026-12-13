# Kcal Ledger

A closed single-user nutrition ledger for tracking daily calories, macronutrients, and hydration on Cloudflare Workers + D1 — built around deterministic math, reusable personal **Saved Foods**, a pluggable Hybrid **Estimation Provider** (Gemini Structured Output with mandatory **Preview & Confirm**), and a 100% client-side in-memory **Demo Sandbox** with optional BYOK Gemini support.

> **Status:** Active development. The clean baseline is live on `main` and vertical-slice implementation follows the [Master Spec (#1)](https://github.com/fabogit/showcase-kcal-ledger/issues/1) across [Milestones M1–M5](https://github.com/fabogit/showcase-kcal-ledger/milestones).

## Architecture & Domain Docs

- [Domain Glossary](./GLOSSARY.md) — canonical ubiquitous language (`Owner`, `Diary Day`, `Meal Entry`, `Saved Food`, `Immutable Snapshot`, `Preview & Confirm`, `Demo Sandbox`).
- **Architectural Decision Records:**
  - [ADR-0001 — Cloudflare Workers + D1 Free Tier with Closed Single-User Access](./docs/adr/0001-cloudflare-workers-d1-single-user.md)
  - [ADR-0002 — In-House Passphrase Auth with PBKDF2-SHA256 (100k), Stateless HMAC Cookie & Atomic D1 Rate Limiting](./docs/adr/0002-in-house-passphrase-auth-pbkdf2.md)
  - [ADR-0003 — Interactive In-Memory Demo Sandbox with Client-Side BYOK Gemini (`sessionStorage`)](./docs/adr/0003-demo-sandbox-in-memory-byok.md)
  - [ADR-0004 — Hybrid EstimationProvider, Preview & Confirm, Deterministic Totals & Immutable Meal Snapshots](./docs/adr/0004-hybrid-estimation-and-immutable-ledger.md)

## Tech Stack

- **Frontend:** React 19, Vite+ (`vp`), TypeScript 7, `@vitejs/plugin-react`, Material Design 3 CSS tokens
- **Runtime & Platform:** Cloudflare Workers (`@cloudflare/vite-plugin`, Wrangler), Cloudflare D1 (introduced in [M1 #2](https://github.com/fabogit/showcase-kcal-ledger/issues/2))
- **API & Validation (M1+):** Hono + Zod v4 (`z.toJSONSchema()` for Gemini Structured Output)
- **Testing & Quality:** Vitest (`vp test run`), Testing Library, `vp check` (Oxlint / Oxfmt), `tsc -b --noEmit`

## Local Development

**Requirements:** Node.js `>= 26`, `pnpm >= 11`.

```bash
pnpm install
pnpm dev        # Start local Vite+ + Cloudflare Workers dev server
pnpm check      # Lint and format checks
pnpm test       # Run unit & component tests
pnpm typecheck  # TypeScript project-reference check
pnpm build      # Production build
```

### Local D1 & Owner Auth Setup

1. Apply the initial local D1 migration:

   ```bash
   pnpm run db:migrate:local
   ```

2. Generate `OWNER_PASSPHRASE_HASH` and `SESSION_SECRET` (16–1024 character Passphrase via masked prompt or piped stdin, never shell arguments) and copy them into a local `.dev.vars` file (`.dev.vars` is gitignored — never commit it):

   ```bash
   cp .dev.vars.example .dev.vars
   pnpm run hash-passphrase
   ```

3. **Production secret rotation:** Rotate both secrets together in Cloudflare Workers so all previously issued `kcal_ledger_session` cookies are invalidated immediately:

   ```bash
   wrangler secret put OWNER_PASSPHRASE_HASH
   wrangler secret put SESSION_SECRET
   ```
