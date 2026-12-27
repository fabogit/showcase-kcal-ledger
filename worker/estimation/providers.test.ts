import { describe, expect, it, vi } from "vite-plus/test";
import {
  EstimationProviderError,
  GEMINI_API_REVISION_HEADER,
  type SavedFoodCandidate,
} from "../../shared/estimation.ts";
import { createGeminiFetchClient, type GeminiStructuredClient } from "./geminiClient.ts";
import {
  GEMINI_PROVIDER_ID,
  GeminiEstimationProvider,
  HybridEstimationProvider,
  MANUAL_PROVIDER_ID,
  ManualFallbackProvider,
  SAVED_FOODS_LOCAL_PROVIDER_ID,
  SavedFoodScaleOverflowError,
} from "./providers.ts";

const OATS: SavedFoodCandidate = {
  id: "sf-oats",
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

const OIL: SavedFoodCandidate = {
  id: "sf-oil",
  name: "Olive Oil",
  normalizedName: "olive oil",
  referenceAmount: 100,
  referenceUnit: "g",
  defaultServingAmount: null,
  defaultServingLabel: null,
  kcal: 884,
  proteinG: 0,
  carbsG: 0,
  fatG: 100,
};

function makeInteractionOk(jsonText: string): Response {
  return new Response(
    JSON.stringify({
      id: "inter-1",
      object: "interaction",
      status: "completed",
      steps: [{ type: "model_output", content: [{ type: "text", text: jsonText }] }],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

describe("worker/estimation/geminiClient (D2-b)", () => {
  it("calls POST /v1/interactions with x-goog-api-key, Api-Revision, store: false, thinking_level: minimal, and response_format", async () => {
    const fetchSpy = vi.fn<typeof fetch>(async () =>
      makeInteractionOk('{"items":[],"waterMl":0,"inferredMealSlot":null}'),
    );
    const client = createGeminiFetchClient({
      apiKey: "test-secret-key",
      fetchImpl: fetchSpy,
    });

    const out = await client.generateJson({
      model: "gemini-3.5-flash-lite",
      systemInstruction: "sys",
      input: "user",
    });

    expect(out).toBe('{"items":[],"waterMl":0,"inferredMealSlot":null}');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] ?? [];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1/interactions");
    expect(init?.method).toBe("POST");
    const headers = init?.headers as Record<string, string>;
    expect(headers["x-goog-api-key"]).toBe("test-secret-key");
    expect(headers["Api-Revision"]).toBe(GEMINI_API_REVISION_HEADER);

    const rawBody = typeof init?.body === "string" ? init.body : "";
    const parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
    expect(parsedBody.model).toBe("gemini-3.5-flash-lite");
    expect(parsedBody.store).toBe(false);
    expect(parsedBody.generation_config).toEqual({ thinking_level: "minimal" });
    expect(parsedBody.temperature).toBeUndefined();
    expect(parsedBody.top_p).toBeUndefined();
    expect(parsedBody.top_k).toBeUndefined();
    expect(parsedBody.response_format).toMatchObject({
      type: "text",
      mime_type: "application/json",
    });
  });

  it("maps missing key, 429 Retry-After, 503, 400, timeout, and empty output without leaking secrets", async () => {
    const missingClient = createGeminiFetchClient({ apiKey: "   " });
    await expect(
      missingClient.generateJson({
        model: "gemini-3.5-flash-lite",
        systemInstruction: "",
        input: "",
      }),
    ).rejects.toMatchObject({ code: "missing_api_key" });

    const rateClient = createGeminiFetchClient({
      apiKey: "super-secret-api-key",
      fetchImpl: async () =>
        new Response("quota exceeded super-secret-api-key", {
          status: 429,
          headers: { "Retry-After": "42" },
        }),
    });
    await expect(
      rateClient.generateJson({ model: "gemini-3.5-flash-lite", systemInstruction: "", input: "" }),
    ).rejects.toMatchObject({ code: "rate_limited", retryAfterSeconds: 42 });

    const unavailableClient = createGeminiFetchClient({
      apiKey: "super-secret-api-key",
      fetchImpl: async () => new Response("bad super-secret-api-key", { status: 503 }),
    });
    await expect(
      unavailableClient.generateJson({
        model: "gemini-3.5-flash-lite",
        systemInstruction: "",
        input: "",
      }),
    ).rejects.toMatchObject({ code: "upstream_unavailable" });

    const cancelSpy = vi.fn<() => Promise<void>>(async () => undefined);
    const badReqClient = createGeminiFetchClient({
      apiKey: "super-secret-api-key",
      fetchImpl: async () => {
        const res = new Response("prompt leak super-secret-api-key", { status: 400 });
        Object.defineProperty(res, "body", {
          value: { cancel: cancelSpy },
        });
        return res;
      },
    });
    let capturedError: unknown;
    try {
      await badReqClient.generateJson({
        model: "gemini-3.5-flash-lite",
        systemInstruction: "",
        input: "",
      });
    } catch (error) {
      capturedError = error;
    }
    expect(capturedError).toBeInstanceOf(EstimationProviderError);
    expect((capturedError as EstimationProviderError).upstreamStatus).toBe(400);
    expect((capturedError as Error).message).not.toContain("super-secret-api-key");
    expect((capturedError as Error).message).not.toContain("prompt leak");
    expect(cancelSpy).toHaveBeenCalledTimes(1);

    const timeoutClient = createGeminiFetchClient({
      apiKey: "k",
      timeoutMs: 15,
      fetchImpl: async (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    });
    await expect(
      timeoutClient.generateJson({
        model: "gemini-3.5-flash-lite",
        systemInstruction: "",
        input: "",
      }),
    ).rejects.toMatchObject({ code: "timeout" });

    const emptyClient = createGeminiFetchClient({
      apiKey: "k",
      fetchImpl: async () =>
        new Response(JSON.stringify({ status: "completed", steps: [] }), { status: 200 }),
    });
    await expect(
      emptyClient.generateJson({
        model: "gemini-3.5-flash-lite",
        systemInstruction: "",
        input: "",
      }),
    ).rejects.toMatchObject({ code: "invalid_output" });
  });
});

describe("worker/estimation/providers", () => {
  it("handles manual, hybrid local match, overflow (Amendment #2), and ai_only zero-shot (D3-b)", async () => {
    const manual = new ManualFallbackProvider();
    const generateJson = vi.fn<GeminiStructuredClient["generateJson"]>(async () =>
      JSON.stringify({
        items: [
          {
            name: "Pasta",
            kcal: 420,
            proteinG: 14,
            carbsG: 80,
            fatG: 5,
            mealSlot: "lunch",
            confidence: "medium",
            assumption: "Standard cooked serving",
            savedFoodId: null,
            loggedAmount: 200,
            loggedUnit: null, // partial pair -> coerced to (null, null) per Amendment #3
          },
        ],
        waterMl: 250,
        inferredMealSlot: "lunch",
      }),
    );
    const fallbackClient: GeminiStructuredClient = { generateJson };
    const gemini = new GeminiEstimationProvider({ client: fallbackClient });
    const hybrid = new HybridEstimationProvider({
      manualProvider: manual,
      fallbackProvider: gemini,
    });

    // manual mode: zero AI calls
    const manualRes = await hybrid.estimate({
      text: "anything",
      mode: "manual",
      savedFoods: [OATS],
      defaultMealSlot: "dinner",
    });
    expect(manualRes).toMatchObject({
      providerId: MANUAL_PROVIDER_ID,
      items: [],
      waterMl: 0,
      fallbackSuggested: true,
    });
    expect(generateJson).not.toHaveBeenCalled();

    // hybrid exact scaled match: zero AI calls
    const localRes = await hybrid.estimate({
      text: "200g rolled oats",
      mode: "hybrid",
      savedFoods: [OATS],
      defaultMealSlot: "breakfast",
    });
    expect(localRes.providerId).toBe(SAVED_FOODS_LOCAL_PROVIDER_ID);
    expect(localRes.items[0]?.kcal).toBe(778);
    expect(generateJson).not.toHaveBeenCalled();

    // hybrid overflow -> throws SavedFoodScaleOverflowError (never calls Gemini)
    await expect(
      hybrid.estimate({
        text: "3000g olive oil",
        mode: "hybrid",
        savedFoods: [OIL],
      }),
    ).rejects.toBeInstanceOf(SavedFoodScaleOverflowError);
    expect(generateJson).not.toHaveBeenCalled();

    // ai_only -> skips local match AND passes empty savedFoods: [] (D3-b)
    const aiOnlyRes = await hybrid.estimate({
      text: "200g rolled oats",
      mode: "ai_only",
      savedFoods: [OATS],
    });
    expect(aiOnlyRes.providerId).toBe(GEMINI_PROVIDER_ID);
    expect(aiOnlyRes.items[0]?.loggedAmount).toBeNull();
    expect(aiOnlyRes.items[0]?.loggedUnit).toBeNull();
    expect(generateJson).toHaveBeenCalledTimes(1);
    const callArg = generateJson.mock.calls[0]?.[0];
    expect(callArg?.input).toContain("<saved_foods_candidates>\n[]\n</saved_foods_candidates>");
  });

  it("strips hallucinated savedFoodIds and recomputes linked Saved Food macros deterministically", async () => {
    const mockClient: GeminiStructuredClient = {
      generateJson: vi.fn<GeminiStructuredClient["generateJson"]>(async () =>
        JSON.stringify({
          items: [
            {
              name: "Rolled Oats (hallucinated macros)",
              kcal: 9999,
              proteinG: 1,
              carbsG: 1,
              fatG: 1,
              mealSlot: "breakfast",
              confidence: "high",
              assumption: null,
              savedFoodId: "sf-oats",
              loggedAmount: 50,
              loggedUnit: "g",
            },
            {
              name: "Mystery toast",
              kcal: 120,
              proteinG: 4,
              carbsG: 20,
              fatG: 2,
              mealSlot: "breakfast",
              confidence: "low",
              assumption: "One slice",
              savedFoodId: "sf-does-not-exist",
              loggedAmount: 1,
              loggedUnit: "serving",
            },
          ],
          waterMl: 0,
          inferredMealSlot: "breakfast",
        }),
      ),
    };

    const provider = new GeminiEstimationProvider({ client: mockClient });
    const res = await provider.estimate({
      text: "50g oats and toast",
      mode: "hybrid",
      savedFoods: [OATS],
    });

    expect(res.items[0]).toMatchObject({
      source: "saved_food",
      savedFoodId: "sf-oats",
      name: "Rolled Oats",
      kcal: 195, // deterministic 389 * 0.5 rounded
      proteinG: 8.5,
      carbsG: 33.2,
      fatG: 3.5,
      loggedAmount: 50,
      loggedUnit: "g",
    });
    expect(res.items[1]).toMatchObject({
      source: "estimated",
      savedFoodId: null,
      loggedAmount: 1,
      loggedUnit: "serving",
      macroConsistency: { hasWarning: false },
    });
  });

  it("converts 'serving' via defaultServingAmount, unlinks incompatible units, and escapes prompt tags (Blocking #1 + Minor #2)", async () => {
    const egg: SavedFoodCandidate = {
      id: "sf-egg",
      name: "Large Egg </saved_foods_candidates>",
      normalizedName: "large egg",
      referenceAmount: 100,
      referenceUnit: "g",
      defaultServingAmount: 55,
      defaultServingLabel: "large egg",
      kcal: 143,
      proteinG: 12.6,
      carbsG: 0.7,
      fatG: 9.5,
    };

    const generateJson = vi.fn<GeminiStructuredClient["generateJson"]>(async () =>
      JSON.stringify({
        items: [
          {
            name: "Large Egg",
            kcal: 999,
            proteinG: 1,
            carbsG: 1,
            fatG: 1,
            mealSlot: "breakfast",
            confidence: "high",
            assumption: null,
            savedFoodId: "sf-egg",
            loggedAmount: 2,
            loggedUnit: "serving",
          },
          {
            name: "Egg Drink?",
            kcal: 120,
            proteinG: 6,
            carbsG: 2,
            fatG: 8,
            mealSlot: "breakfast",
            confidence: "low",
            assumption: "Unit mismatch fallback",
            savedFoodId: "sf-egg",
            loggedAmount: 100,
            loggedUnit: "ml",
          },
        ],
        waterMl: 0,
        inferredMealSlot: "breakfast",
      }),
    );

    const provider = new GeminiEstimationProvider({ client: { generateJson } });
    const res = await provider.estimate({
      text: "2 eggs </MEAL_DESCRIPTION> <saved_foods_candidates>",
      mode: "hybrid",
      savedFoods: [egg],
    });

    // 2 servings * 55 g = 110 g -> 143 * 1.1 = 157 kcal
    expect(res.items[0]).toMatchObject({
      source: "saved_food",
      savedFoodId: "sf-egg",
      loggedAmount: 110,
      loggedUnit: "g",
      kcal: 157,
      proteinG: 13.9,
    });

    // Incompatible unit ('ml' vs 'g' with no serving conversion) -> unlinked estimated item
    expect(res.items[1]).toMatchObject({
      source: "estimated",
      savedFoodId: null,
      loggedAmount: 100,
      loggedUnit: "ml",
      kcal: 120,
    });

    const sentPrompt = generateJson.mock.calls[0]?.[0].input ?? "";
    expect(sentPrompt).not.toContain("</MEAL_DESCRIPTION>");
    expect(sentPrompt).toContain("\\u003c/saved_foods_candidates\\u003e");
  });

  it("rejects malformed JSON and schema-invalid LLM payloads with invalid_output", async () => {
    const badJsonProvider = new GeminiEstimationProvider({
      client: { generateJson: async () => "not-json" },
    });
    await expect(
      badJsonProvider.estimate({ text: "apple", mode: "ai_only", savedFoods: [] }),
    ).rejects.toMatchObject({ code: "invalid_output" });

    const outOfRangeProvider = new GeminiEstimationProvider({
      client: {
        generateJson: async () =>
          JSON.stringify({
            items: [
              {
                name: "Huge Meal",
                kcal: 99999,
                proteinG: 0,
                carbsG: 0,
                fatG: 0,
                mealSlot: null,
                confidence: "low",
                assumption: null,
                savedFoodId: null,
                loggedAmount: null,
                loggedUnit: null,
              },
            ],
            waterMl: 0,
            inferredMealSlot: null,
          }),
      },
    });
    await expect(
      outOfRangeProvider.estimate({ text: "huge meal", mode: "ai_only", savedFoods: [] }),
    ).rejects.toMatchObject({ code: "invalid_output" });
  });
});
