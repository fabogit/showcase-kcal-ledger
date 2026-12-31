import type { z } from "zod";
import {
  DailySnapshotSchema,
  DeleteMealResponseSchema,
  MealEntrySchema,
  type CreateMealRequest,
  type DailySnapshot,
  type MealEntry,
  type UpdateMealRequest,
} from "../../shared/diary.ts";
import {
  EstimationResponseSchema,
  type EstimateMealRequest,
  type EstimationResponse,
} from "../../shared/estimation.ts";
import {
  DeleteHydrationResponseSchema,
  HydrationEntrySchema,
  type CreateHydrationRequest,
  type HydrationEntry,
  type UpdateHydrationRequest,
} from "../../shared/hydration.ts";
import {
  DeleteSavedFoodResponseSchema,
  SavedFoodListResponseSchema,
  SavedFoodSchema,
  type CreateSavedFoodRequest,
  type SavedFood,
  type SavedFoodListItem,
  type UpdateSavedFoodRequest,
} from "../../shared/savedFoods.ts";
import {
  PublicDatasetSearchResponseSchema,
  type PublicDatasetSearchRequest,
  type PublicDatasetSearchResponse,
} from "../../shared/publicFoods.ts";
import {
  UserSettingsSchema,
  type UpdateSettingsRequest,
  type UserSettings,
} from "../../shared/settings.ts";
import { ApiError, parseErrorResponse } from "./apiError.ts";
import type { DataRepository } from "./repository.ts";

async function parseValidatedJson<T>(
  response: Response,
  schema: z.ZodType<T>,
  label: string,
): Promise<T> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError(`Server returned an invalid ${label} response.`, response.status);
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiError(`Server returned an invalid ${label} payload.`, response.status);
  }
  return parsed.data;
}

/**
 * Authenticated Owner repository communicating with the Cloudflare Worker API.
 */
export class ApiRepository implements DataRepository {
  readonly mode = "owner" as const;

  async getSettings(): Promise<UserSettings> {
    const response = await fetch("/api/settings", {
      method: "GET",
      credentials: "same-origin",
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return parseValidatedJson(response, UserSettingsSchema, "settings");
  }

  async updateSettings(input: UpdateSettingsRequest): Promise<UserSettings> {
    const response = await fetch("/api/settings", {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return parseValidatedJson(response, UserSettingsSchema, "settings");
  }

  async getDailySnapshot(date?: string): Promise<DailySnapshot> {
    const query = date !== undefined ? `?date=${encodeURIComponent(date)}` : "";
    const response = await fetch(`/api/diary${query}`, {
      method: "GET",
      credentials: "same-origin",
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return parseValidatedJson(response, DailySnapshotSchema, "diary");
  }

  async createMeal(input: CreateMealRequest): Promise<MealEntry> {
    const response = await fetch("/api/meals", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return parseValidatedJson(response, MealEntrySchema, "meal");
  }

  async updateMeal(id: string, input: UpdateMealRequest): Promise<MealEntry> {
    const response = await fetch(`/api/meals/${encodeURIComponent(id)}`, {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return parseValidatedJson(response, MealEntrySchema, "meal");
  }

  async deleteMeal(id: string): Promise<void> {
    // Keep csrfGuard unchanged: send Content-Type: application/json with no request body.
    const response = await fetch(`/api/meals/${encodeURIComponent(id)}`, {
      method: "DELETE",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    await parseValidatedJson(response, DeleteMealResponseSchema, "delete meal");
  }

  async createHydration(input: CreateHydrationRequest): Promise<HydrationEntry> {
    const response = await fetch("/api/hydration", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return parseValidatedJson(response, HydrationEntrySchema, "hydration");
  }

  async updateHydration(id: string, input: UpdateHydrationRequest): Promise<HydrationEntry> {
    const response = await fetch(`/api/hydration/${encodeURIComponent(id)}`, {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return parseValidatedJson(response, HydrationEntrySchema, "hydration");
  }

  async deleteHydration(id: string): Promise<void> {
    // Keep csrfGuard unchanged: send Content-Type: application/json with no request body.
    const response = await fetch(`/api/hydration/${encodeURIComponent(id)}`, {
      method: "DELETE",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    await parseValidatedJson(response, DeleteHydrationResponseSchema, "delete hydration");
  }

  async getSavedFoods(query?: string): Promise<SavedFoodListItem[]> {
    const trimmed = query?.trim();
    const qs = trimmed ? `?q=${encodeURIComponent(trimmed)}` : "";
    const response = await fetch(`/api/saved-foods${qs}`, {
      method: "GET",
      credentials: "same-origin",
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    const parsed = await parseValidatedJson(response, SavedFoodListResponseSchema, "saved foods");
    return parsed.items;
  }

  async createSavedFood(input: CreateSavedFoodRequest): Promise<SavedFood> {
    const response = await fetch("/api/saved-foods", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return parseValidatedJson(response, SavedFoodSchema, "saved food");
  }

  async updateSavedFood(id: string, input: UpdateSavedFoodRequest): Promise<SavedFood> {
    const response = await fetch(`/api/saved-foods/${encodeURIComponent(id)}`, {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return parseValidatedJson(response, SavedFoodSchema, "saved food");
  }

  async deleteSavedFood(id: string): Promise<void> {
    // Keep csrfGuard unchanged: send Content-Type: application/json with no request body.
    const response = await fetch(`/api/saved-foods/${encodeURIComponent(id)}`, {
      method: "DELETE",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    await parseValidatedJson(response, DeleteSavedFoodResponseSchema, "delete saved food");
  }

  async estimateMeal(
    input: EstimateMealRequest,
    signal?: AbortSignal,
  ): Promise<EstimationResponse> {
    const response = await fetch("/api/estimate", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return parseValidatedJson(response, EstimationResponseSchema, "estimation");
  }

  async searchPublicFoods(
    input: PublicDatasetSearchRequest,
    signal?: AbortSignal,
  ): Promise<PublicDatasetSearchResponse> {
    const params = new URLSearchParams();
    params.set("q", input.q.trim());
    if (input.limit !== undefined) {
      params.set("limit", String(input.limit));
    }
    if (input.provider !== undefined) {
      params.set("provider", input.provider);
    }
    const response = await fetch(`/api/public-foods/search?${params.toString()}`, {
      method: "GET",
      credentials: "same-origin",
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) {
      throw await parseErrorResponse(response);
    }
    return parseValidatedJson(response, PublicDatasetSearchResponseSchema, "public food search");
  }
}
