---
status: accepted
---

# Hybrid EstimationProvider, Preview & Confirm, Deterministic Totals & Immutable Meal Snapshots

Meal logging decouples AI interpretation from ledger persistence: pluggable `EstimationProvider` implementations return validated structured drafts into a mandatory Preview & Confirm step, all Daily Summary totals and 4-4-9 checks are computed deterministically in shared code, and Meal Entries always store an Immutable Snapshot of their nutritional values alongside an optional `saved_food_id` (`ON DELETE SET NULL`).

## Considered Options

- **Hybrid `EstimationProvider` + Preview & Confirm + Immutable Snapshot + flexible Saved Food reference unit (chosen):** Avoids AI hallucinated totals or silent writes, saves API calls on exact Saved Food matches, preserves historical accuracy when Saved Foods change, and supports both `100 g`/`100 ml` base ingredients and `1 serving` composite dishes via `reference_amount` + `reference_unit`.
- **Direct AI write-through without Preview & Confirm:** Faster by one tap, but allows hallucinated portions, wrong assumptions, or malformed entries to corrupt the ledger silently.
- **Normalized FK-only Meal Entries (computing history from Saved Foods at read time):** Editing a Saved Food's macros would retroactively rewrite past Diary Days, breaking ledger integrity.
- **Rigid per-100g-only Saved Foods:** Eliminates duplicate gram entries but breaks discrete items (eggs, protein bars), liquids (`ml`), and "Save as Saved Food" from estimated dishes whose total gram weight is unknown.

## Consequences

- `saved_foods` defaults in UI to `100 g` (eliminating duplicate gram variants for staple foods) while allowing `ml` and `serving` plus optional `default_serving_amount` / `default_serving_label` (e.g., `1 large egg = 55 g`).
- Hydration quick-add never invokes an AI provider; AI-extracted `waterMl` is proposed as an editable draft inside Preview & Confirm (`source = 'estimated'`).
- The 4-4-9 check (`kcal >= 50` and `> 15%` divergence) is strictly a non-blocking Macro Consistency Warning so legitimate edge cases like alcohol (7 kcal/g) and fiber (2 kcal/g) remain loggable.
- Ledger-event `POST` endpoints (`POST /api/meals`, `POST /api/hydration`) enforce transparent idempotency on `client_request_id` (`201 Created` on first write, `200 OK` returning the existing row on retry); `POST /api/saved-foods` omits `client_request_id` and instead enforces natural uniqueness on `normalized_name` (`409 Conflict` on duplicates).
