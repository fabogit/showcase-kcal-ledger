---
status: accepted
---

# Cloudflare Workers + D1 Free Tier with Closed Single-User Access

Kcal Ledger deploys its React SPA static assets and Hono API Worker together on Cloudflare Workers (`*.workers.dev`) backed by Cloudflare D1, with access restricted strictly to a single Owner and public registration disabled.

## Considered Options

- **Cloudflare Workers + D1 (chosen):** Zero cold-start sleep delays, unified static + API origin (simplifying `SameSite=Strict` cookies and CSRF), SQLite semantics, and predictable free-tier limits with no billing-account risk.
- **Render / Fly.io + managed Postgres:** Free-tier spin-down cold starts degrade quick mobile meal logging; always-on tiers introduce recurring cost.
- **Firebase / GCP Cloud Run + Firestore:** Requires enabling a GCP billing account for outbound AI calls and adds multi-tenant auth/PII compliance surface we explicitly do not want.
- **Public multi-user SaaS:** Exposes free-tier AI and D1 quotas to abuse and requires handling third-party health/nutrition PII.

## Consequences

- No multi-tenant `user_id` column is needed in D1; `user_settings` is a singleton row (`id = 1`).
- Portfolio visitors cannot sign up; they experience the product exclusively through the isolated client-side Demo Sandbox (see ADR-0003).
