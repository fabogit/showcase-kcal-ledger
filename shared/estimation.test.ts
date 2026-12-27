import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_GEMINI_MODEL,
  ESTIMATION_MAX_ITEMS,
  EstimateMealRequestSchema,
  EstimationProviderError,
  EstimationResponseSchema,
  GeminiEstimationPayloadSchema,
  buildGeminiEstimationJsonSchema,
  createEstimationProviderRegistry,
  extractInteractionOutputText,
  normalizeGeminiModel,
  sanitizeEstimatedItemPortion,
  type EstimationProvider,
} from "./estimation.ts";
import { MEAL_RAW_INPUT_MAX } from "./diary.ts";
import { checkMacroCalorieConsistency } from "./nutrition.ts";

describe("shared/estimation contracts", () => {
  it("validates EstimateMealRequestSchema strictly and trims input text", () => {
    const parsed = EstimateMealRequestSchema.safeParse({
      text: "  200g oats  ",
      mode: "hybrid",
      entryDate: "2026-12-27",
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual({
      text: "200g oats",
      mode: "hybrid",
      entryDate: "2026-12-27",
    });

    expect(EstimateMealRequestSchema.safeParse({ text: "   ", mode: "hybrid" }).success).toBe(
      false,
    );
    expect(
      EstimateMealRequestSchema.safeParse({
        text: "a".repeat(MEAL_RAW_INPUT_MAX + 1),
        mode: "hybrid",
      }).success,
    ).toBe(false);
    expect(
      EstimateMealRequestSchema.safeParse({ text: "oats", mode: "hybrid", extra: true }).success,
    ).toBe(false);
    expect(EstimateMealRequestSchema.safeParse({ text: "oats", mode: "magic" }).success).toBe(
      false,
    );
  });

  it("enforces source/savedFoodId and loggedAmount/loggedUnit pairing invariants on EstimationResponseSchema", () => {
    const baseItem = {
      name: "Greek Yogurt",
      kcal: 150,
      proteinG: 15,
      carbsG: 8,
      fatG: 6,
      source: "estimated" as const,
      mealSlot: "breakfast" as const,
      confidence: "high" as const,
      assumption: "Standard plain yogurt",
      savedFoodId: null,
      loggedAmount: null,
      loggedUnit: null,
      macroConsistency: checkMacroCalorieConsistency(150, 15, 8, 6),
    };

    expect(
      EstimationResponseSchema.safeParse({
        items: [baseItem],
        waterMl: 300,
        providerId: "gemini",
        inferredMealSlot: "breakfast",
        rawInput: "greek yogurt and water",
        fallbackSuggested: false,
      }).success,
    ).toBe(true);

    // savedFoodId requires source: "saved_food"
    expect(
      EstimationResponseSchema.safeParse({
        items: [{ ...baseItem, savedFoodId: "sf-1" }],
        waterMl: 0,
        providerId: "gemini",
        inferredMealSlot: null,
        rawInput: "greek yogurt",
        fallbackSuggested: false,
      }).success,
    ).toBe(false);

    // Partial loggedAmount/loggedUnit pair must fail
    expect(
      EstimationResponseSchema.safeParse({
        items: [{ ...baseItem, loggedAmount: 150, loggedUnit: null }],
        waterMl: 0,
        providerId: "gemini",
        inferredMealSlot: null,
        rawInput: "greek yogurt",
        fallbackSuggested: false,
      }).success,
    ).toBe(false);

    // Rejects > ESTIMATION_MAX_ITEMS
    expect(
      EstimationResponseSchema.safeParse({
        items: Array.from({ length: ESTIMATION_MAX_ITEMS + 1 }, () => baseItem),
        waterMl: 0,
        providerId: "gemini",
        inferredMealSlot: null,
        rawInput: "buffet",
        fallbackSuggested: false,
      }).success,
    ).toBe(false);
  });

  it("generates a flat Gemini JSON Schema without $schema metadata via Zod v4 z.toJSONSchema()", () => {
    const schema = buildGeminiEstimationJsonSchema();
    expect(schema).toMatchObject({ type: "object" });
    expect("$schema" in schema).toBe(false);
    expect(schema.required).toEqual(
      expect.arrayContaining(["items", "waterMl", "inferredMealSlot"]),
    );

    const parsed = GeminiEstimationPayloadSchema.safeParse({
      items: [
        {
          name: "Espresso",
          kcal: 5,
          proteinG: 0,
          carbsG: 1,
          fatG: 0,
          mealSlot: "breakfast",
          confidence: "high",
          assumption: "Single unsweetened shot",
          savedFoodId: null,
          loggedAmount: null,
          loggedUnit: null,
        },
      ],
      waterMl: 250,
      inferredMealSlot: "breakfast",
    });
    expect(parsed.success).toBe(true);
  });

  it("sanitizes estimated-item portion pairs to (null, null) unless both are valid (Amendment #3)", () => {
    expect(sanitizeEstimatedItemPortion(150, "g")).toEqual({
      loggedAmount: 150,
      loggedUnit: "g",
    });
    expect(sanitizeEstimatedItemPortion(150, null)).toEqual({
      loggedAmount: null,
      loggedUnit: null,
    });
    expect(sanitizeEstimatedItemPortion(null, "g")).toEqual({
      loggedAmount: null,
      loggedUnit: null,
    });
    expect(sanitizeEstimatedItemPortion(0, "g")).toEqual({
      loggedAmount: null,
      loggedUnit: null,
    });
    expect(sanitizeEstimatedItemPortion(100001, "g")).toEqual({
      loggedAmount: null,
      loggedUnit: null,
    });
    expect(sanitizeEstimatedItemPortion(100, "cup")).toEqual({
      loggedAmount: null,
      loggedUnit: null,
    });
  });

  it("extracts trailing model_output text from completed Interactions API REST responses", () => {
    expect(
      extractInteractionOutputText({
        status: "completed",
        steps: [
          { type: "thought", signature: "sig" },
          {
            type: "model_output",
            content: [{ type: "text", text: '{"items":' }],
          },
          {
            type: "model_output",
            content: [{ type: "text", text: '[], "waterMl":0, "inferredMealSlot":null}' }],
          },
        ],
      }),
    ).toBe('{"items":[], "waterMl":0, "inferredMealSlot":null}');

    expect(
      extractInteractionOutputText({
        status: "failed",
        steps: [{ type: "model_output", content: [{ type: "text", text: "{}" }] }],
      }),
    ).toBeNull();

    expect(extractInteractionOutputText({ status: "completed", steps: [] })).toBeNull();
    expect(
      extractInteractionOutputText({
        status: "completed",
        steps: [
          { type: "model_output", content: [{ type: "text", text: '{"stale":true}' }] },
          { type: "thought", signature: "sig" },
          { type: "model_output", content: [] },
        ],
      }),
    ).toBeNull();
    expect(extractInteractionOutputText("not-an-object")).toBeNull();
  });

  it("validates GEMINI_MODEL conservatively and falls back to DEFAULT_GEMINI_MODEL", () => {
    expect(normalizeGeminiModel(undefined)).toBe(DEFAULT_GEMINI_MODEL);
    expect(normalizeGeminiModel("   ")).toBe(DEFAULT_GEMINI_MODEL);
    expect(normalizeGeminiModel("  gemini-helium  ")).toBe("gemini-helium");
    expect(normalizeGeminiModel("../bad/model")).toBe(DEFAULT_GEMINI_MODEL);
  });

  it("supports provider registration and lookup via createEstimationProviderRegistry", () => {
    const stubProvider: EstimationProvider = {
      id: "manual",
      async estimate(request) {
        return {
          items: [],
          waterMl: 0,
          providerId: "manual",
          inferredMealSlot: null,
          rawInput: request.text,
          fallbackSuggested: true,
        };
      },
    };
    const registry = createEstimationProviderRegistry([stubProvider]);
    expect(registry.has("manual")).toBe(true);
    expect(registry.get("manual")).toBe(stubProvider);
    expect(registry.get("missing")).toBeUndefined();

    const err = new EstimationProviderError("rate_limited", "Rate limit exceeded", 30);
    expect(err.code).toBe("rate_limited");
    expect(err.retryAfterSeconds).toBe(30);
  });
});
