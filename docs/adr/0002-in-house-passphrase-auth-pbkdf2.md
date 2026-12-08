---
status: accepted
---

# In-House Passphrase Auth with PBKDF2-SHA256 (100k), Stateless HMAC Cookie & Atomic D1 Rate Limiting

Owner authentication uses a single strong Passphrase hashed with `PBKDF2-SHA256` at `100,000` iterations (the maximum iteration count supported by Cloudflare Workers Web Crypto), an HMAC-SHA256 signed `kcal_ledger_session` cookie (`HttpOnly; SameSite=Strict; Secure`, fixed 14-day TTL), and atomic SQL brute-force rate limiting in D1 keyed by domain-separated HMAC of `CF-Connecting-IP` (5 failures / 15 min per IP; 20 failures / 15 min globally).

## Considered Options

- **In-house PBKDF2 + HMAC cookie + D1 rate limit (chosen):** Zero external auth vendor lock-in, no third-party session fees, fits a closed single-user threat model, and runs natively on Web Crypto.
- **Argon2id / scrypt in Worker:** Not available in Workers Web Crypto; pure-JS or WASM implementations risk hitting free-tier Worker CPU time limits.
- **Third-party Auth (Clerk / Auth0 / Cloudflare Access):** Adds vendor configuration overhead or custom-domain dependencies unnecessary for a single-owner showcase app on `*.workers.dev`.
- **Database-backed session table:** Adds a D1 read on every authenticated request; unnecessary when single-owner session revocation is cleanly achieved by rotating `SESSION_SECRET`.

## Consequences

- Because PBKDF2 is capped at `100,000` iterations on Workers, the passphrase hashing CLI must enforce a strict minimum length (`>= 16` characters) to ensure high entropy.
- `X-Forwarded-For` must never be trusted for rate-limit IP extraction (use `CF-Connecting-IP` only, falling back to `127.0.0.1` strictly on local dev).
- Rate-limit increments must execute in a single atomic SQL statement to prevent concurrent read-modify-write bypasses.
- Passphrase rotation requires rotating `OWNER_PASSPHRASE_HASH` and `SESSION_SECRET` together via `wrangler secret put` so all previously issued cookies are immediately invalidated.
