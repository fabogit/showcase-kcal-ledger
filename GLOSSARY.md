# Kcal Ledger

A closed single-user nutrition ledger for tracking daily calories, macronutrients, and hydration with deterministic totals, reusable personal foods, and human-in-the-loop AI estimation.

## Access & Modes

**Owner**:
The single authorized person whose personal nutrition ledger is persisted in Kcal Ledger.
_Avoid_: User, account, customer, tenant

**Passphrase**:
The Owner's secret credential used to unlock an authenticated personal session.
_Avoid_: Password, PIN, API key

**Demo Sandbox**:
An isolated, interactive client-side mode seeded with sample entries where edits remain temporary and never read or write the Owner's ledger.
_Avoid_: Guest mode, test mode, preview mode, staging

**BYOK (Bring Your Own Key)**:
A visitor-supplied Gemini API credential used exclusively inside the Demo Sandbox for temporary client-side estimation.
_Avoid_: Server key, owner key, shared key

## Ledger & Nutrition

**Diary Day**:
A single calendar date (`YYYY-MM-DD`) in the Owner's configured local time zone that groups all Meal Entries and Hydration Entries logged for that day.
_Avoid_: Log day, bucket, journal page

**Meal Entry**:
A recorded consumption event on a Diary Day containing its name, energy (kcal), macronutrients (protein, carbs, fat), optional Meal Slot, provenance, and timestamps.
_Avoid_: Food log, intake, meal record, item

**Meal Slot**:
An optional eating window (`breakfast`, `lunch`, `dinner`, or `snack`) used to group Meal Entries within a Diary Day.
_Avoid_: Meal type, category, course

**Hydration Entry**:
A recorded fluid intake volume in milliliters attributed to a Diary Day.
_Avoid_: Water log, drink entry, fluid record

**Saved Food**:
A reusable personal food template storing reference nutritional values for an explicit reference amount and unit (grams, milliliters, or serving) plus an optional default serving definition.
_Avoid_: Favorite, custom food, preset, recipe

**Immutable Snapshot**:
The nutritional values copied onto a Meal Entry at logging time so subsequent edits or deletions of a Saved Food never alter historical Diary Days.
_Avoid_: Live link, dynamic projection

**Daily Summary**:
The deterministic aggregate of calories, macronutrients, and hydration consumed on a Diary Day compared against the Owner's Daily Targets.
_Avoid_: Stats, report, roll-up

**Macro Consistency Warning**:
A non-blocking notice surfaced when a Meal Entry's reported calories diverge materially from the 4-4-9 macronutrient formula (`4×protein + 4×carbs + 9×fat`).
_Avoid_: Validation error, macro error

**Daily Targets**:
The Owner's configured daily goals for calories, protein, carbs, fat, and hydration, together with their local time zone and default Estimation Mode.
_Avoid_: Profile, preferences, budget

## Estimation

**Estimation Mode**:
The logging strategy (`hybrid`, `ai_only`, or `manual`) governing whether free-text meal descriptions resolve via Saved Foods, AI estimation, or direct manual entry.
_Avoid_: Input mode, AI toggle

**Estimation Provider**:
A pluggable strategy that turns a free-text (or, in Phase 2, audio) meal description into structured draft items and optional hydration without persisting them.
_Avoid_: AI service, LLM client, parser

**Preview & Confirm**:
The mandatory review step where draft items, stated assumptions, optional hydration, and any Macro Consistency Warnings are inspected and edited before saving to a Diary Day.
_Avoid_: Auto-log, instant save, AI commit
