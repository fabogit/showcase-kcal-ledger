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
}
