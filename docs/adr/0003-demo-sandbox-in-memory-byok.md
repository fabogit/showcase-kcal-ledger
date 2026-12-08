---
status: accepted
---

# Interactive In-Memory Demo Sandbox with Client-Side BYOK Gemini (`sessionStorage`)

The Demo Sandbox runs 100% client-side behind the same repository interface as Owner mode, allowing full interactive CRUD on in-memory fixtures and optional BYOK Gemini estimation directly from the browser while guaranteeing zero network reads or writes against the production Worker or D1.

## Considered Options

- **Interactive in-RAM Demo Sandbox + client-side BYOK in `sessionStorage` (chosen):** Lets portfolio visitors experience the full logging, scaling, hydration, and AI Preview & Confirm workflows without risking Owner data or free-tier Worker/Gemini quotas.
- **Strictly read-only Demo:** Prevents visitors from testing quick-add hydration, Saved Food scaling, or completing a BYOK Gemini estimation into the Diary, making BYOK largely pointless.
- **Server-proxied Demo Gemini calls or ephemeral Demo D1 tenant:** Exposes the Worker and D1 quotas to public abuse and forces the Worker to handle visitor API keys in transit.
- **Storing BYOK key in `localStorage`:** Leaves visitor credentials persisted across browser sessions on disk; `sessionStorage` (or RAM) scopes exposure strictly to the active tab session.

## Consequences

- All UI views depend on a shared `DataRepository` abstraction (`ApiRepository` for Owner mode, `DemoRepository` for Demo Sandbox); Demo mode must never invoke `/api/*` endpoints.
- Demo state resets cleanly on page reload or via an explicit "Reset Demo" action, and displays a persistent banner indicating in-memory sandbox state.
- BYOK Gemini requests are sent directly from the browser to the Google Gemini API and never touch the Cloudflare Worker.
