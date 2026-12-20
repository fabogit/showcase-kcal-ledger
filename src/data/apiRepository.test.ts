import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { ApiError } from "./apiError.ts";
import { ApiRepository } from "./apiRepository.ts";
import { AuthApiError } from "./authClient.ts";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("ApiError and ApiRepository seam", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps AuthApiError as an instance of shared ApiError", () => {
    const authErr = new AuthApiError("Locked out", 429, 60);
    expect(authErr).toBeInstanceOf(ApiError);
    expect(authErr.status).toBe(429);
    expect(authErr.retryAfterSeconds).toBe(60);
  });

  it("exposes mode='owner' and loads validated settings with credentials='same-origin'", async () => {
    const persisted = {
      dailyKcalTarget: 2200,
      dailyProteinTargetG: 165.5,
      dailyCarbsTargetG: 230,
      dailyFatTargetG: 75,
      dailyWaterTargetMl: 2500,
      timezone: "Europe/Rome",
      defaultEstimationMode: "hybrid",
      updatedAt: "2026-12-20T12:00:00.000Z",
    };

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(persisted, 200));

    const repository = new ApiRepository();
    expect(repository.mode).toBe("owner");

    await expect(repository.getSettings()).resolves.toEqual(persisted);
    expect(fetchSpy).toHaveBeenCalledWith("/api/settings", {
      method: "GET",
      credentials: "same-origin",
    });
  });

  it("throws ApiError instead of silently returning defaults on malformed server payloads", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse({ dailyKcalTarget: "not-a-number" }, 200))
      .mockResolvedValueOnce(
        new Response("not-json", { status: 200, headers: { "Content-Type": "text/plain" } }),
      );

    const repository = new ApiRepository();
    await expect(repository.getSettings()).rejects.toBeInstanceOf(ApiError);
    await expect(repository.getSettings()).rejects.toBeInstanceOf(ApiError);
  });

  it("sends JSON PUT requests with credentials='same-origin' and parses structured 400 fieldErrors", async () => {
    const payload = {
      dailyKcalTarget: 2400,
      dailyProteinTargetG: 170,
      dailyCarbsTargetG: 250,
      dailyFatTargetG: 80,
      dailyWaterTargetMl: 3000,
      timezone: "America/New_York",
      defaultEstimationMode: "manual" as const,
    };
    const saved = { ...payload, updatedAt: "2026-12-20T14:00:00.000Z" };

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(saved, 200))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: "Enter a valid canonical IANA time zone.",
            fieldErrors: { timezone: "Enter a valid canonical IANA time zone." },
          },
          400,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({ error: "Too many failed attempts." }, 429, { "Retry-After": "45" }),
      );

    const repository = new ApiRepository();
    await expect(repository.updateSettings(payload)).resolves.toEqual(saved);
    expect(fetchSpy).toHaveBeenCalledWith("/api/settings", {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    await expect(repository.updateSettings(payload)).rejects.toMatchObject({
      name: "ApiError",
      status: 400,
      message: "Enter a valid canonical IANA time zone.",
      fieldErrors: { timezone: "Enter a valid canonical IANA time zone." },
    });

    await expect(repository.getSettings()).rejects.toMatchObject({
      name: "ApiError",
      status: 429,
      retryAfterSeconds: 45,
    });
  });

  it("accepts server-persisted time zones absent from local Intl.supportedValuesOf on GET and PUT while rejecting invalid timezone shapes", async () => {
    const crossEngineResponse = {
      dailyKcalTarget: 2100,
      dailyProteinTargetG: 155,
      dailyCarbsTargetG: 225,
      dailyFatTargetG: 70,
      dailyWaterTargetMl: 2000,
      timezone: "Europe/Kyiv",
      defaultEstimationMode: "hybrid" as const,
      updatedAt: "2026-12-20T14:30:00.000Z",
    };

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(crossEngineResponse, 200))
      .mockResolvedValueOnce(
        jsonResponse({ ...crossEngineResponse, timezone: "Custom/PersistedZone" }, 200),
      )
      .mockResolvedValueOnce(jsonResponse({ ...crossEngineResponse, timezone: "" }, 200))
      .mockResolvedValueOnce(jsonResponse({ ...crossEngineResponse, timezone: 42 }, 200))
      .mockResolvedValueOnce(
        jsonResponse({ ...crossEngineResponse, timezone: "a".repeat(101) }, 200),
      );

    const repository = new ApiRepository();
    await expect(repository.getSettings()).resolves.toEqual(crossEngineResponse);
    await expect(
      repository.updateSettings({
        dailyKcalTarget: 2100,
        dailyProteinTargetG: 155,
        dailyCarbsTargetG: 225,
        dailyFatTargetG: 70,
        dailyWaterTargetMl: 2000,
        timezone: "Custom/PersistedZone",
        defaultEstimationMode: "hybrid",
      }),
    ).resolves.toEqual({ ...crossEngineResponse, timezone: "Custom/PersistedZone" });

    await expect(repository.getSettings()).rejects.toBeInstanceOf(ApiError);
    await expect(repository.getSettings()).rejects.toBeInstanceOf(ApiError);
    await expect(repository.getSettings()).rejects.toBeInstanceOf(ApiError);
  });
});
