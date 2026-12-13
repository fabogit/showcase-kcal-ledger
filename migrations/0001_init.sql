-- Initial schema for Kcal Ledger (Milestone M1 / Issue #2) on Cloudflare D1

CREATE TABLE IF NOT EXISTS auth_rate_limits (
  ip_hash TEXT PRIMARY KEY,
  failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  first_failed_at INTEGER NOT NULL,
  locked_until INTEGER
);

CREATE TABLE IF NOT EXISTS user_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  daily_kcal_target INTEGER NOT NULL DEFAULT 2000 CHECK (daily_kcal_target > 0 AND daily_kcal_target <= 20000),
  daily_protein_target_g REAL NOT NULL DEFAULT 150 CHECK (daily_protein_target_g >= 0 AND daily_protein_target_g <= 1000),
  daily_carbs_target_g REAL NOT NULL DEFAULT 220 CHECK (daily_carbs_target_g >= 0 AND daily_carbs_target_g <= 1500),
  daily_fat_target_g REAL NOT NULL DEFAULT 70 CHECK (daily_fat_target_g >= 0 AND daily_fat_target_g <= 500),
  daily_water_target_ml INTEGER NOT NULL DEFAULT 2000 CHECK (daily_water_target_ml >= 0 AND daily_water_target_ml <= 15000),
  timezone TEXT NOT NULL DEFAULT 'UTC',
  default_estimation_mode TEXT NOT NULL DEFAULT 'hybrid' CHECK (default_estimation_mode IN ('hybrid', 'ai_only', 'manual')),
  updated_at TEXT NOT NULL
);
