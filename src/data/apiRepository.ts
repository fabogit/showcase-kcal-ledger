import {
  UserSettingsSchema,
  type UpdateSettingsRequest,
  type UserSettings,
} from "../../shared/settings.ts";
import { ApiError, parseErrorResponse } from "./apiError.ts";
import type { DataRepository } from "./repository.ts";

async function parseValidatedSettings(response: Response): Promise<UserSettings> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError("Server returned an invalid settings response.", response.status);
  }

  const parsed = UserSettingsSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiError("Server returned an invalid settings payload.", response.status);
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
    return parseValidatedSettings(response);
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
    return parseValidatedSettings(response);
  }
}
