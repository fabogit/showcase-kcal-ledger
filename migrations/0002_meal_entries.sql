-- Daily Diary Meal Entries schema (Milestone M2 / Issue #4) on Cloudflare D1

CREATE TABLE IF NOT EXISTS meal_entries (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  client_request_id TEXT NOT NULL UNIQUE CHECK (length(client_request_id) BETWEEN 1 AND 128),
  entry_date TEXT NOT NULL CHECK (
    length(entry_date) = 10
    AND entry_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
  ),
  logged_at TEXT NOT NULL CHECK (length(logged_at) > 0),
  meal_slot TEXT CHECK (
    meal_slot IS NULL
    OR meal_slot IN ('breakfast', 'lunch', 'dinner', 'snack')
  ),
  name TEXT NOT NULL CHECK (length(trim(name)) >= 1 AND length(name) <= 200),
  kcal INTEGER NOT NULL CHECK (kcal >= 0 AND kcal <= 20000),
  protein_g REAL NOT NULL DEFAULT 0 CHECK (protein_g >= 0 AND protein_g <= 2000),
  carbs_g REAL NOT NULL DEFAULT 0 CHECK (carbs_g >= 0 AND carbs_g <= 2000),
  fat_g REAL NOT NULL DEFAULT 0 CHECK (fat_g >= 0 AND fat_g <= 2000),
  source TEXT NOT NULL CHECK (source IN ('user', 'estimated', 'saved_food')),
  assumption TEXT CHECK (assumption IS NULL OR length(assumption) <= 500),
  raw_input TEXT CHECK (raw_input IS NULL OR length(raw_input) <= 1000),
  created_at TEXT NOT NULL CHECK (length(created_at) > 0),
  updated_at TEXT NOT NULL CHECK (length(updated_at) > 0)
);

CREATE INDEX IF NOT EXISTS idx_meal_entries_entry_date_logged_at
  ON meal_entries (entry_date, logged_at);
