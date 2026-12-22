import type {
  CreateMealRequest,
  DailySnapshot,
  MealEntry,
  UpdateMealRequest,
} from "../../shared/diary.ts";
import type {
  CreateHydrationRequest,
  HydrationEntry,
  UpdateHydrationRequest,
} from "../../shared/hydration.ts";
import type { UpdateSettingsRequest, UserSettings } from "../../shared/settings.ts";

export type RepositoryMode = "owner" | "demo";

/**
 * Shared persistence seam consumed by Kcal Ledger views.
 * ApiRepository serves Owner mode; DemoRepository (Milestone M4) implements this purely in RAM.
 */
export interface DataRepository {
  readonly mode: RepositoryMode;
  getSettings(): Promise<UserSettings>;
  updateSettings(input: UpdateSettingsRequest): Promise<UserSettings>;
  getDailySnapshot(date?: string): Promise<DailySnapshot>;
  createMeal(input: CreateMealRequest): Promise<MealEntry>;
  updateMeal(id: string, input: UpdateMealRequest): Promise<MealEntry>;
  deleteMeal(id: string): Promise<void>;
  createHydration(input: CreateHydrationRequest): Promise<HydrationEntry>;
  updateHydration(id: string, input: UpdateHydrationRequest): Promise<HydrationEntry>;
  deleteHydration(id: string): Promise<void>;
}
