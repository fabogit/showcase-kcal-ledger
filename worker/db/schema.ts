import { index, integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * Defined strictly for complete 5-table schema-parity verification in worker/db/schema.test.ts.
 * worker/auth/rateLimit.ts MUST remain raw parameterized SQL inside db.batch() to preserve
 * single-statement cross-bucket atomicity.
 *
 * All tables intentionally use plain integer/real/text columns without custom mode coercions
 * so corrupted persisted values pass directly into runtime validators and sanitizers.
 */
export const authRateLimits = sqliteTable("auth_rate_limits", {
  ipHash: text("ip_hash").primaryKey(),
  failedAttempts: integer("failed_attempts").notNull().default(0),
  firstFailedAt: integer("first_failed_at").notNull(),
  lockedUntil: integer("locked_until"),
});

export const userSettings = sqliteTable("user_settings", {
  id: integer("id").primaryKey(),
  dailyKcalTarget: integer("daily_kcal_target").notNull().default(2000),
  dailyProteinTargetG: real("daily_protein_target_g").notNull().default(150),
  dailyCarbsTargetG: real("daily_carbs_target_g").notNull().default(220),
  dailyFatTargetG: real("daily_fat_target_g").notNull().default(70),
  dailyWaterTargetMl: integer("daily_water_target_ml").notNull().default(2000),
  timezone: text("timezone").notNull().default("UTC"),
  defaultEstimationMode: text("default_estimation_mode").notNull().default("hybrid"),
  updatedAt: text("updated_at").notNull(),
  // Appended strictly after updatedAt to match ALTER TABLE user_settings ADD COLUMN order.
  enablePublicDatasets: integer("enable_public_datasets").notNull().default(0),
});

export const savedFoods = sqliteTable("saved_foods", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  normalizedName: text("normalized_name").notNull().unique(),
  referenceAmount: real("reference_amount").notNull(),
  referenceUnit: text("reference_unit").notNull(),
  defaultServingAmount: real("default_serving_amount"),
  defaultServingLabel: text("default_serving_label"),
  kcal: integer("kcal").notNull(),
  proteinG: real("protein_g").notNull().default(0),
  carbsG: real("carbs_g").notNull().default(0),
  fatG: real("fat_g").notNull().default(0),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const mealEntries = sqliteTable(
  "meal_entries",
  {
    id: text("id").primaryKey(),
    clientRequestId: text("client_request_id").notNull().unique(),
    entryDate: text("entry_date").notNull(),
    loggedAt: text("logged_at").notNull(),
    mealSlot: text("meal_slot"),
    name: text("name").notNull(),
    kcal: integer("kcal").notNull(),
    proteinG: real("protein_g").notNull().default(0),
    carbsG: real("carbs_g").notNull().default(0),
    fatG: real("fat_g").notNull().default(0),
    source: text("source").notNull(),
    assumption: text("assumption"),
    rawInput: text("raw_input"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    // Appended strictly after updatedAt to match ALTER TABLE meal_entries ADD COLUMN order.
    savedFoodId: text("saved_food_id").references(() => savedFoods.id, { onDelete: "set null" }),
    loggedAmount: real("logged_amount"),
    loggedUnit: text("logged_unit"),
  },
  (table) => [
    index("idx_meal_entries_entry_date_logged_at").on(table.entryDate, table.loggedAt),
    index("idx_meal_entries_saved_food_id_logged_at").on(table.savedFoodId, table.loggedAt),
  ],
);

export const hydrationEntries = sqliteTable(
  "hydration_entries",
  {
    id: text("id").primaryKey(),
    clientRequestId: text("client_request_id").notNull().unique(),
    entryDate: text("entry_date").notNull(),
    loggedAt: text("logged_at").notNull(),
    amountMl: integer("amount_ml").notNull(),
    source: text("source").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("idx_hydration_entries_entry_date_logged_at").on(table.entryDate, table.loggedAt),
  ],
);

export const schema = {
  authRateLimits,
  userSettings,
  savedFoods,
  mealEntries,
  hydrationEntries,
};
