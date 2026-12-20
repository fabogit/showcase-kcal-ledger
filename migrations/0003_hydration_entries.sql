-- Daily Diary Hydration Entries schema (Milestone M2 / Issue #5) on Cloudflare D1

CREATE TABLE IF NOT EXISTS hydration_entries (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  client_request_id TEXT NOT NULL UNIQUE CHECK (length(client_request_id) BETWEEN 1 AND 128),
  entry_date TEXT NOT NULL CHECK (
    length(entry_date) = 10
    AND entry_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
  ),
  logged_at TEXT NOT NULL CHECK (length(logged_at) > 0),
  amount_ml INTEGER NOT NULL CHECK (
    typeof(amount_ml) = 'integer'
    AND amount_ml >= 1
    AND amount_ml <= 10000
  ),
  source TEXT NOT NULL CHECK (source IN ('quick_add', 'manual', 'estimated')),
  created_at TEXT NOT NULL CHECK (length(created_at) > 0),
  updated_at TEXT NOT NULL CHECK (length(updated_at) > 0)
);

CREATE INDEX IF NOT EXISTS idx_hydration_entries_entry_date_logged_at
  ON hydration_entries (entry_date, logged_at);
