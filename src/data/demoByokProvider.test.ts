import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  GEMINI_API_REVISION_HEADER,
  GEMINI_INTERACTIONS_ENDPOINT,
  type SavedFoodCandidate,
} from "../../shared/estimation.ts";
import { mapEstimationErrorStatus } from "../../shared/estimationProviders.ts";
import { clearDemoByokKey, setDemoByokKey } from "./demoByokKey.ts";
import {
  MISSING_DEMO_BYOK_KEY_MESSAGE,
  createDemoByokEstimationProvider,
} from "./demoByokProvider.ts";

const OATS: SavedFoodCandidate = {
  id: "demo-food-oats",
  name: "Rolled Oats",
  normalizedName: "rolled oats",
  referenceAmount: 100,
  referenceUnit: "g",
  defaultServingAmount: null,
  defaultServingLabel: null,
  kcal: 389,
  proteinG: 16.9,
  carbsG: 66.3,
  fatG: 6.9,
};

function makeInteractionOk(jsonText: string): Response {
  return new Response(
    JSON.stringify({
      id: "demo-inter-1",
      object: "interaction",
      status: "completed",
      steps: [{ type: "model_output", content: [{ type: "text", text: jsonText }] }],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

describe("src/data/demoByokProvider", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearDemoByokKey();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("reads the BYOK key lazily, calls Gemini directly with browser hardening, validates with Zod, and strips hallucinated savedFoodId", async () => {
    const fetchSpy = vi.fn<typeof fetch>(async () =>
      makeInteractionOk(
        JSON.stringify({
          items: [
            {
              name: "Rolled Oats",
              kcal: 999,
              proteinG: 1,
              carbsG: 1,
              fatG: 1,
              mealSlot: "breakfast",
              confidence: "high",
              assumption: "Matched oats",
              savedFoodId: "demo-food-oats",
              loggedAmount: 50,
              loggedUnit: "g",
            },
            {
              name: "Hallucinated Link",
              kcal: 200,
              proteinG: 10,
              carbsG: 20,
              fatG: 8,
              mealSlot: null,
              confidence: "medium",
              assumption: "Estimated portion",
              savedFoodId: "does-not-exist",
              loggedAmount: 120,
              loggedUnit: "g",
            },
          ],
          waterMl: 300,
          inferredMealSlot: "breakfast",
        }),
      ),
    );

    const provider = createDemoByokEstimationProvider({ fetchImpl: fetchSpy });

    // No key yet -> missing_api_key without calling fetch
    await expect(
      provider.estimate({ text: "50g oats and coffee", mode: "hybrid", savedFoods: [OATS] }),
    ).rejects.toMatchObject({
      code: "missing_api_key",
      message: MISSING_DEMO_BYOK_KEY_MESSAGE,
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    // Save key after construction -> picked up lazily on next call
    setDemoByokKey("AIzaSyLazyKey123");
    const response = await provider.estimate({
      text: "50g oats and toast",
      mode: "hybrid",
      savedFoods: [OATS],
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] ?? [];
    expect(url).toBe(GEMINI_INTERACTIONS_ENDPOINT);
    const urlText = typeof url === "string" ? url : "";
    expect(urlText).not.toContain("/api/");
    expect(urlText).not.toContain("?key=");
    expect(init).toMatchObject({
      method: "POST",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    const headers = init?.headers as Record<string, string>;
    expect(headers["x-goog-api-key"]).toBe("AIzaSyLazyKey123");
    expect(headers["Api-Revision"]).toBe(GEMINI_API_REVISION_HEADER);

    expect(response.providerId).toBe("gemini");
    expect(response.waterMl).toBe(300);
    // Matched Saved Food recomputed deterministically (50g = half of 100g)
    expect(response.items[0]).toMatchObject({
      source: "saved_food",
      savedFoodId: "demo-food-oats",
      kcal: 195,
      loggedAmount: 50,
      loggedUnit: "g",
    });
    // Unknown savedFoodId stripped back to estimated
    expect(response.items[1]).toMatchObject({
      source: "estimated",
      savedFoodId: null,
      kcal: 200,
    });

    // Clear key -> immediately reverts to missing_api_key without recreating provider
    clearDemoByokKey();
    await expect(
      provider.estimate({ text: "toast", mode: "hybrid", savedFoods: [] }),
    ).rejects.toMatchObject({ code: "missing_api_key" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("maps Gemini 400/401/403 to invalid_api_key (502, never 401), 429 with/without Retry-After, 503, 504, TypeError, and invalid_output", async () => {
    setDemoByokKey("AIzaSyTestKey999");

    for (const status of [400, 401, 403] as const) {
      const provider = createDemoByokEstimationProvider({
        fetchImpl: async () => new Response("rejected", { status }),
      });
      const err = await provider
        .estimate({ text: "toast", mode: "hybrid", savedFoods: [] })
        .catch((caught: unknown) => caught);
      expect(err).toMatchObject({
        code: "invalid_api_key",
        upstreamStatus: status,
        message: expect.stringMatching(/Settings/i),
      });
      expect(mapEstimationErrorStatus(err as Parameters<typeof mapEstimationErrorStatus>[0])).toBe(
        502,
      );
      expect(
        mapEstimationErrorStatus(err as Parameters<typeof mapEstimationErrorStatus>[0]),
      ).not.toBe(401);
    }

    // 429 with Retry-After
    const rateWithHeader = createDemoByokEstimationProvider({
      fetchImpl: async () =>
        new Response("quota", { status: 429, headers: { "Retry-After": "30" } }),
    });
    await expect(
      rateWithHeader.estimate({ text: "toast", mode: "hybrid", savedFoods: [] }),
    ).rejects.toMatchObject({ code: "rate_limited", retryAfterSeconds: 30 });

    // 429 without Retry-After
    const rateBare = createDemoByokEstimationProvider({
      fetchImpl: async () => new Response("quota", { status: 429 }),
    });
    await expect(
      rateBare.estimate({ text: "toast", mode: "hybrid", savedFoods: [] }),
    ).rejects.toMatchObject({ code: "rate_limited", retryAfterSeconds: undefined });

    // 503 upstream unavailable
    const unavailable = createDemoByokEstimationProvider({
      fetchImpl: async () => new Response("down", { status: 503 }),
    });
    await expect(
      unavailable.estimate({ text: "toast", mode: "hybrid", savedFoods: [] }),
    ).rejects.toMatchObject({ code: "upstream_unavailable", upstreamStatus: 503 });

    // Network/CORS TypeError
    const networkErr = createDemoByokEstimationProvider({
      fetchImpl: async () => {
        throw new TypeError("Failed to fetch");
      },
    });
    await expect(
      networkErr.estimate({ text: "toast", mode: "hybrid", savedFoods: [] }),
    ).rejects.toMatchObject({
      code: "upstream_unavailable",
      message: expect.stringMatching(/CORS/i),
    });

    // TimeoutError -> 504
    const timeoutProvider = createDemoByokEstimationProvider({
      timeoutMs: 25,
      fetchImpl: async (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason);
          });
        }),
    });
    await expect(
      timeoutProvider.estimate({ text: "toast", mode: "hybrid", savedFoods: [] }),
    ).rejects.toMatchObject({ code: "timeout" });

    // Invalid JSON output -> invalid_output (502)
    const badJson = createDemoByokEstimationProvider({
      fetchImpl: async () => makeInteractionOk("not-json"),
    });
    await expect(
      badJson.estimate({ text: "toast", mode: "hybrid", savedFoods: [] }),
    ).rejects.toMatchObject({ code: "invalid_output" });
  });
});
