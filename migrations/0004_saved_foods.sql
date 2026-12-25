-- Saved Foods library and Meal Entry linking schema (Milestone M3 / Issue #6) on Cloudflare D1

CREATE TABLE IF NOT EXISTS saved_foods (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  name TEXT NOT NULL CHECK (length(trim(name)) >= 1 AND length(name) <= 200),
  normalized_name TEXT NOT NULL UNIQUE CHECK (
    length(normalized_name) >= 1
    AND length(normalized_name) <= 200
  ),
  reference_amount REAL NOT NULL CHECK (
    typeof(reference_amount) IN ('integer', 'real')
    AND reference_amount > 0
    AND reference_amount <= 100000
  ),
  reference_unit TEXT NOT NULL CHECK (reference_unit IN ('g', 'ml', 'serving')),
  default_serving_amount REAL CHECK (
    default_serving_amount IS NULL
    OR (
      typeof(default_serving_amount) IN ('integer', 'real')
      AND default_serving_amount > 0
      AND default_serving_amount <= 100000
    )
  ),
  default_serving_label TEXT CHECK (
    default_serving_label IS NULL
    OR (length(trim(default_serving_label)) >= 1 AND length(default_serving_label) <= 120)
  ),
  kcal INTEGER NOT NULL CHECK (
    typeof(kcal) = 'integer'
    AND kcal >= 0
    AND kcal <= 20000
  ),
  protein_g REAL NOT NULL DEFAULT 0 CHECK (
    typeof(protein_g) IN ('integer', 'real')
    AND protein_g >= 0
    AND protein_g <= 2000
  ),
  carbs_g REAL NOT NULL DEFAULT 0 CHECK (
    typeof(carbs_g) IN ('integer', 'real')
    AND carbs_g >= 0
    AND carbs_g <= 2000
  ),
  fat_g REAL NOT NULL DEFAULT 0 CHECK (
    typeof(fat_g) IN ('integer', 'real')
    AND fat_g >= 0
    AND fat_g <= 2000
  ),
  created_at TEXT NOT NULL CHECK (length(created_at) > 0),
  updated_at TEXT NOT NULL CHECK (length(updated_at) > 0),
  CHECK (
    reference_unit = 'serving'
    OR default_serving_label IS NULL
    OR default_serving_amount IS NOT NULL
  )
);

ALTER TABLE meal_entries
  ADD COLUMN saved_food_id TEXT REFERENCES saved_foods(id) ON DELETE SET NULL
  CHECK (saved_food_id IS NULL OR length(saved_food_id) BETWEEN 1 AND 128);

ALTER TABLE meal_entries
  ADD COLUMN logged_amount REAL
  CHECK (
    logged_amount IS NULL
    OR (
      typeof(logged_amount) IN ('integer', 'real')
      AND logged_amount > 0
      AND logged_amount <= 100000
    )
  );

ALTER TABLE meal_entries
  ADD COLUMN logged_unit TEXT
  CHECK (
    (logged_unit IS NULL OR logged_unit IN ('g', 'ml', 'serving'))
    AND (logged_amount IS NULL) = (logged_unit IS NULL)
  );

CREATE INDEX IF NOT EXISTS idx_meal_entries_saved_food_id_logged_at
  ON meal_entries (saved_food_id, logged_at);
