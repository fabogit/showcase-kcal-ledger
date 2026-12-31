-- Opt-in public nutrition dataset lookup toggle (Phase 2 / Issue #10) on Cloudflare D1

ALTER TABLE user_settings
  ADD COLUMN enable_public_datasets INTEGER NOT NULL DEFAULT 0
  CHECK (typeof(enable_public_datasets) = 'integer' AND enable_public_datasets IN (0, 1));
