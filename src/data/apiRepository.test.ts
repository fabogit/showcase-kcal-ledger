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
      enablePublicDatasets: false,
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
      enablePublicDatasets: true,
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
      enablePublicDatasets: false,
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
        enablePublicDatasets: false,
      }),
    ).resolves.toEqual({ ...crossEngineResponse, timezone: "Custom/PersistedZone" });

    await expect(repository.getSettings()).rejects.toBeInstanceOf(ApiError);
    await expect(repository.getSettings()).rejects.toBeInstanceOf(ApiError);
    await expect(repository.getSettings()).rejects.toBeInstanceOf(ApiError);
  });

  it("loads daily diary snapshots (omitted or explicit date) and rejects malformed responses", async () => {
    const snapshot = {
      date: "2026-06-15",
      meals: [],
      hydration: [],
      settings: {
        dailyKcalTarget: 2000,
        dailyProteinTargetG: 150,
        dailyCarbsTargetG: 220,
        dailyFatTargetG: 70,
        dailyWaterTargetMl: 2000,
        timezone: "UTC",
        defaultEstimationMode: "hybrid",
        enablePublicDatasets: false,
        updatedAt: null,
      },
      summary: {
        entryDate: "2026-06-15",
        totalKcal: 0,
        totalProteinG: 0,
        totalCarbsG: 0,
        totalFatG: 0,
        totalWaterMl: 0,
        kcalTarget: 2000,
        proteinTargetG: 150,
        carbsTargetG: 220,
        fatTargetG: 70,
        waterTargetMl: 2000,
      },
    };

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(snapshot, 200))
      .mockResolvedValueOnce(jsonResponse(snapshot, 200))
      .mockResolvedValueOnce(jsonResponse({ date: "bad-date" }, 200))
      .mockResolvedValueOnce(
        new Response("not-json", { status: 200, headers: { "Content-Type": "text/plain" } }),
      );

    const repository = new ApiRepository();
    await expect(repository.getDailySnapshot()).resolves.toEqual(snapshot);
    expect(fetchSpy).toHaveBeenNthCalledWith(1, "/api/diary", {
      method: "GET",
      credentials: "same-origin",
    });

    await expect(repository.getDailySnapshot("2026-06-15")).resolves.toEqual(snapshot);
    expect(fetchSpy).toHaveBeenNthCalledWith(2, "/api/diary?date=2026-06-15", {
      method: "GET",
      credentials: "same-origin",
    });

    await expect(repository.getDailySnapshot("2026-06-15")).rejects.toBeInstanceOf(ApiError);
    await expect(repository.getDailySnapshot("2026-06-15")).rejects.toBeInstanceOf(ApiError);
  });

  it("creates (201/200), updates (PATCH), and deletes (bodiless JSON header) meals with strict validation", async () => {
    const mealInput = {
      clientRequestId: "11111111-1111-4111-8111-111111111111",
      entryDate: "2026-06-15",
      mealSlot: "lunch" as const,
      name: "Chicken salad",
      kcal: 450,
      proteinG: 42,
      carbsG: 18,
      fatG: 22,
      source: "user" as const,
    };

    const persisted = {
      ...mealInput,
      id: "meal/with-slash",
      loggedAt: "2026-06-15T12:15:00.000Z",
      assumption: null,
      rawInput: null,
      createdAt: "2026-06-15T12:15:00.000Z",
      updatedAt: "2026-06-15T12:15:00.000Z",
      savedFoodId: null,
      loggedAmount: null,
      loggedUnit: null,
    };

    const updated = {
      ...persisted,
      kcal: 480,
      updatedAt: "2026-06-15T12:20:00.000Z",
    };

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(persisted, 201))
      .mockResolvedValueOnce(jsonResponse(persisted, 200))
      .mockResolvedValueOnce(
        jsonResponse(
          { error: "Meal name is required.", fieldErrors: { name: "Meal name is required." } },
          400,
        ),
      )
      .mockResolvedValueOnce(jsonResponse(updated, 200))
      .mockResolvedValueOnce(jsonResponse({ ok: true, id: persisted.id }, 200))
      .mockResolvedValueOnce(jsonResponse({ error: "Meal entry not found" }, 404));

    const repository = new ApiRepository();

    await expect(repository.createMeal(mealInput)).resolves.toEqual(persisted);
    expect(fetchSpy).toHaveBeenNthCalledWith(1, "/api/meals", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(mealInput),
    });

    // Idempotent retry returning 200 OK is accepted transparently.
    await expect(repository.createMeal(mealInput)).resolves.toEqual(persisted);

    await expect(repository.createMeal(mealInput)).rejects.toMatchObject({
      name: "ApiError",
      status: 400,
      fieldErrors: { name: "Meal name is required." },
    });

    await expect(repository.updateMeal(persisted.id, { kcal: 480 })).resolves.toEqual(updated);
    expect(fetchSpy).toHaveBeenNthCalledWith(4, `/api/meals/${encodeURIComponent(persisted.id)}`, {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kcal: 480 }),
    });

    await expect(repository.deleteMeal(persisted.id)).resolves.toBeUndefined();
    const deleteInit = fetchSpy.mock.calls[4]?.[1];
    expect(fetchSpy).toHaveBeenNthCalledWith(5, `/api/meals/${encodeURIComponent(persisted.id)}`, {
      method: "DELETE",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
    });
    expect(deleteInit?.body).toBeUndefined();

    await expect(repository.deleteMeal("missing")).rejects.toMatchObject({
      name: "ApiError",
      status: 404,
    });
  });

  it("loads populated hydration in getDailySnapshot and validates create (201/200), update (PATCH), and bodiless delete hydration calls", async () => {
    const hydrationInput = {
      clientRequestId: "22222222-2222-4222-8222-222222222222",
      entryDate: "2026-06-15",
      amountMl: 250,
      source: "quick_add" as const,
    };

    const persistedHydration = {
      ...hydrationInput,
      id: "hyd/with-slash",
      loggedAt: "2026-06-15T08:00:00.000Z",
      createdAt: "2026-06-15T08:00:00.000Z",
      updatedAt: "2026-06-15T08:00:00.000Z",
    };

    const updatedHydration = {
      ...persistedHydration,
      amountMl: 500,
      updatedAt: "2026-06-15T08:10:00.000Z",
    };

    const populatedSnapshot = {
      date: "2026-06-15",
      meals: [],
      hydration: [persistedHydration],
      settings: {
        dailyKcalTarget: 2000,
        dailyProteinTargetG: 150,
        dailyCarbsTargetG: 220,
        dailyFatTargetG: 70,
        dailyWaterTargetMl: 2000,
        timezone: "UTC",
        defaultEstimationMode: "hybrid",
        enablePublicDatasets: false,
        updatedAt: null,
      },
      summary: {
        entryDate: "2026-06-15",
        totalKcal: 0,
        totalProteinG: 0,
        totalCarbsG: 0,
        totalFatG: 0,
        totalWaterMl: 250,
        kcalTarget: 2000,
        proteinTargetG: 150,
        carbsTargetG: 220,
        fatTargetG: 70,
        waterTargetMl: 2000,
      },
    };

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(populatedSnapshot, 200))
      .mockResolvedValueOnce(
        jsonResponse({ ...populatedSnapshot, hydration: [{ id: "bad", amountMl: 0 }] }, 200),
      )
      .mockResolvedValueOnce(jsonResponse(persistedHydration, 201))
      .mockResolvedValueOnce(jsonResponse(persistedHydration, 200))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: "Amount must be between 1 and 10000 ml.",
            fieldErrors: { amountMl: "Amount must be between 1 and 10000 ml." },
          },
          400,
        ),
      )
      .mockResolvedValueOnce(jsonResponse({ error: "Unauthorized" }, 401))
      .mockResolvedValueOnce(jsonResponse({ id: "bad-payload" }, 201))
      .mockResolvedValueOnce(jsonResponse(updatedHydration, 200))
      .mockResolvedValueOnce(jsonResponse({ error: "Hydration entry not found" }, 404))
      .mockResolvedValueOnce(jsonResponse({ ok: true, id: persistedHydration.id }, 200))
      .mockResolvedValueOnce(jsonResponse({ error: "Hydration entry not found" }, 404));

    const repository = new ApiRepository();

    await expect(repository.getDailySnapshot("2026-06-15")).resolves.toEqual(populatedSnapshot);
    await expect(repository.getDailySnapshot("2026-06-15")).rejects.toBeInstanceOf(ApiError);

    await expect(repository.createHydration(hydrationInput)).resolves.toEqual(persistedHydration);
    expect(fetchSpy).toHaveBeenNthCalledWith(3, "/api/hydration", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(hydrationInput),
    });

    // Idempotent retry returning 200 OK is accepted transparently.
    await expect(repository.createHydration(hydrationInput)).resolves.toEqual(persistedHydration);

    await expect(repository.createHydration(hydrationInput)).rejects.toMatchObject({
      name: "ApiError",
      status: 400,
      fieldErrors: { amountMl: "Amount must be between 1 and 10000 ml." },
    });

    await expect(repository.createHydration(hydrationInput)).rejects.toMatchObject({
      name: "ApiError",
      status: 401,
    });

    await expect(repository.createHydration(hydrationInput)).rejects.toBeInstanceOf(ApiError);

    await expect(
      repository.updateHydration(persistedHydration.id, { amountMl: 500 }),
    ).resolves.toEqual(updatedHydration);
    expect(fetchSpy).toHaveBeenNthCalledWith(
      8,
      `/api/hydration/${encodeURIComponent(persistedHydration.id)}`,
      {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountMl: 500 }),
      },
    );

    await expect(repository.updateHydration("missing", { amountMl: 500 })).rejects.toMatchObject({
      name: "ApiError",
      status: 404,
    });

    await expect(repository.deleteHydration(persistedHydration.id)).resolves.toBeUndefined();
    const deleteInit = fetchSpy.mock.calls[9]?.[1];
    expect(fetchSpy).toHaveBeenNthCalledWith(
      10,
      `/api/hydration/${encodeURIComponent(persistedHydration.id)}`,
      {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
      },
    );
    expect(deleteInit?.body).toBeUndefined();

    await expect(repository.deleteHydration("missing")).rejects.toMatchObject({
      name: "ApiError",
      status: 404,
    });
  });

  it("handles Saved Foods list (with and without ?q=), create (201/409), update (PATCH), and bodiless DELETE", async () => {
    const foodInput = {
      name: "Caffè Latte",
      referenceAmount: 100,
      referenceUnit: "ml" as const,
      defaultServingAmount: 250,
      defaultServingLabel: "cup",
      kcal: 45,
      proteinG: 2.5,
      carbsG: 4,
      fatG: 2,
    };
    const savedFood = {
      ...foodInput,
      id: "sf/with-slash",
      normalizedName: "caffe latte",
      createdAt: "2026-06-15T08:00:00.000Z",
      updatedAt: "2026-06-15T08:00:00.000Z",
    };
    const listItem = {
      ...savedFood,
      usageCount: 3,
      lastUsedAt: "2026-06-15T09:00:00.000Z",
    };
    const updatedFood = {
      ...savedFood,
      kcal: 50,
      updatedAt: "2026-06-15T10:00:00.000Z",
    };

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse({ items: [listItem] }, 200))
      .mockResolvedValueOnce(jsonResponse({ items: [listItem] }, 200))
      .mockResolvedValueOnce(jsonResponse({ items: [{ bad: true }] }, 200))
      .mockResolvedValueOnce(jsonResponse({ error: "Unauthorized" }, 401))
      .mockResolvedValueOnce(jsonResponse(savedFood, 201))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: "A Saved Food with this name already exists.",
            fieldErrors: { name: "A Saved Food with this name already exists." },
          },
          409,
        ),
      )
      .mockResolvedValueOnce(jsonResponse(updatedFood, 200))
      .mockResolvedValueOnce(jsonResponse({ error: "Saved Food not found" }, 404))
      .mockResolvedValueOnce(jsonResponse({ ok: true, id: savedFood.id }, 200))
      .mockResolvedValueOnce(jsonResponse({ error: "Saved Food not found" }, 404));

    const repository = new ApiRepository();

    await expect(repository.getSavedFoods()).resolves.toEqual([listItem]);
    expect(fetchSpy).toHaveBeenNthCalledWith(1, "/api/saved-foods", {
      method: "GET",
      credentials: "same-origin",
    });

    await expect(repository.getSavedFoods("  100% caffe  ")).resolves.toEqual([listItem]);
    expect(fetchSpy).toHaveBeenNthCalledWith(
      2,
      `/api/saved-foods?q=${encodeURIComponent("100% caffe")}`,
      {
        method: "GET",
        credentials: "same-origin",
      },
    );

    await expect(repository.getSavedFoods()).rejects.toBeInstanceOf(ApiError);
    await expect(repository.getSavedFoods()).rejects.toMatchObject({
      name: "ApiError",
      status: 401,
    });

    await expect(repository.createSavedFood(foodInput)).resolves.toEqual(savedFood);
    expect(fetchSpy).toHaveBeenNthCalledWith(5, "/api/saved-foods", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(foodInput),
    });

    await expect(repository.createSavedFood(foodInput)).rejects.toMatchObject({
      name: "ApiError",
      status: 409,
      fieldErrors: { name: "A Saved Food with this name already exists." },
    });

    await expect(repository.updateSavedFood(savedFood.id, { kcal: 50 })).resolves.toEqual(
      updatedFood,
    );
    expect(fetchSpy).toHaveBeenNthCalledWith(
      7,
      `/api/saved-foods/${encodeURIComponent(savedFood.id)}`,
      {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kcal: 50 }),
      },
    );

    await expect(repository.updateSavedFood("missing", { kcal: 50 })).rejects.toMatchObject({
      name: "ApiError",
      status: 404,
    });

    await expect(repository.deleteSavedFood(savedFood.id)).resolves.toBeUndefined();
    const deleteInit = fetchSpy.mock.calls[8]?.[1];
    expect(fetchSpy).toHaveBeenNthCalledWith(
      9,
      `/api/saved-foods/${encodeURIComponent(savedFood.id)}`,
      {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
      },
    );
    expect(deleteInit?.body).toBeUndefined();

    await expect(repository.deleteSavedFood("missing")).rejects.toMatchObject({
      name: "ApiError",
      status: 404,
    });
  });

  it("posts meal estimation requests with AbortSignal, validates response schema, and preserves error code and Retry-After", async () => {
    const estimatePayload = {
      items: [
        {
          name: "Greek Yogurt",
          kcal: 150,
          proteinG: 15,
          carbsG: 8,
          fatG: 6,
          source: "estimated" as const,
          mealSlot: "breakfast" as const,
          confidence: "high" as const,
          assumption: "Plain bowl",
          savedFoodId: null,
          loggedAmount: null,
          loggedUnit: null,
          macroConsistency: {
            expectedKcal: 146,
            deltaKcal: 4,
            discrepancyRatio: 0.0266,
            hasWarning: false,
          },
        },
      ],
      waterMl: 250,
      providerId: "gemini",
      inferredMealSlot: "breakfast" as const,
      rawInput: "greek yogurt and water",
      fallbackSuggested: false,
    };

    const controller = new AbortController();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(estimatePayload, 200))
      .mockResolvedValueOnce(
        jsonResponse(
          { error: "Quota exceeded.", code: "rate_limited", retryAfterSeconds: 20 },
          429,
          { "Retry-After": "20" },
        ),
      )
      .mockResolvedValueOnce(jsonResponse({ items: "bad" }, 200));

    const repository = new ApiRepository();
    const result = await repository.estimateMeal(
      { text: "greek yogurt and water", mode: "hybrid", entryDate: "2026-12-27" },
      controller.signal,
    );
    expect(result).toEqual(estimatePayload);
    expect(fetchSpy).toHaveBeenNthCalledWith(1, "/api/estimate", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "greek yogurt and water",
        mode: "hybrid",
        entryDate: "2026-12-27",
      }),
      signal: controller.signal,
    });

    await expect(repository.estimateMeal({ text: "oats", mode: "ai_only" })).rejects.toMatchObject({
      name: "ApiError",
      status: 429,
      retryAfterSeconds: 20,
      code: "rate_limited",
    });

    await expect(repository.estimateMeal({ text: "oats", mode: "ai_only" })).rejects.toBeInstanceOf(
      ApiError,
    );
  });

  it("queries GET /api/public-foods/search with URL encoding, AbortSignal, Zod validation, and error codes", async () => {
    const validResponse = {
      query: "rolled oats",
      items: [
        {
          provider: "open_food_facts",
          externalId: "3017620422003",
          name: "Rolled Oats",
          brand: "Mill Co",
          referenceAmount: 100,
          referenceUnit: "g",
          defaultServingAmount: 50,
          defaultServingLabel: "50 g",
          kcal: 389,
          proteinG: 16.9,
          carbsG: 66.3,
          fatG: 6.9,
          incompleteMacros: false,
          macroConsistency: {
            expectedKcal: 395,
            deltaKcal: 6,
            discrepancyRatio: 6 / 389,
            hasWarning: false,
          },
        },
      ],
      sourcesQueried: ["open_food_facts"],
      warnings: [],
    };
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse(validResponse, 200))
      .mockResolvedValueOnce(
        jsonResponse({ error: "Disabled", code: "public_datasets_disabled" }, 403),
      )
      .mockResolvedValueOnce(jsonResponse({ query: "oats", items: "bad" }, 200));

    const repository = new ApiRepository();
    const controller = new AbortController();
    await expect(
      repository.searchPublicFoods(
        { q: " rolled oats ", limit: 5, provider: "open_food_facts" },
        controller.signal,
      ),
    ).resolves.toEqual(validResponse);

    expect(fetchSpy).toHaveBeenNthCalledWith(
      1,
      "/api/public-foods/search?q=rolled+oats&limit=5&provider=open_food_facts",
      {
        method: "GET",
        credentials: "same-origin",
        signal: controller.signal,
      },
    );

    await expect(repository.searchPublicFoods({ q: "oats" })).rejects.toMatchObject({
      name: "ApiError",
      status: 403,
      code: "public_datasets_disabled",
    });

    await expect(repository.searchPublicFoods({ q: "oats" })).rejects.toBeInstanceOf(ApiError);
  });
});
