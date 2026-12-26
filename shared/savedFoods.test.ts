import { describe, expect, it } from "vite-plus/test";
import {
  CreateSavedFoodRequestSchema,
  DEFAULT_SERVING_AMOUNT_REQUIRED_ERROR,
  SAVED_FOOD_NAME_MAX,
  SavedFoodListResponseSchema,
  UpdateSavedFoodRequestSchema,
  extractSavedFoodFieldErrors,
  normalizeCreateSavedFoodPayload,
  normalizeSavedFoodName,
  normalizeUpdateSavedFoodPayload,
} from "./savedFoods.ts";

describe("shared Saved Foods normalization and Zod v4 schemas", () => {
  const validCreate = {
    name: "Greek Yogurt",
    referenceAmount: 100,
    referenceUnit: "g" as const,
    kcal: 59,
    proteinG: 10,
    carbsG: 3.6,
    fatG: 0.4,
  };

  it("canonicalizes names with NFKD, nonspacing mark removal, NFKC, whitespace collapse, and lowercase (2A-ii)", () => {
    expect(normalizeSavedFoodName("Caffè")).toBe("caffe");
    expect(normalizeSavedFoodName("caffé")).toBe("caffe");
    expect(normalizeSavedFoodName("  CAFFE  ")).toBe("caffe");
    expect(normalizeSavedFoodName("Crème\u00A0\tbrûlée\n")).toBe("creme brulee");
    expect(normalizeSavedFoodName("ﬁlter coffee")).toBe("filter coffee");
    // Combining-mark-only normalizes to empty string.
    expect(normalizeSavedFoodName("\u0301\u0308")).toBe("");
    // ASCII punctuation (^ and `) MUST be preserved (unlike \p{Diacritic}).
    expect(normalizeSavedFoodName("a^b `note`")).toBe("a^b `note`");
    // NFKD/NFKC expansion example.
    expect(normalizeSavedFoodName("½ cup oats")).toBe("1⁄2 cup oats");
  });

  it("enforces CreateSavedFoodRequestSchema defaults, bounds, normalized_name limits, and 1A-ii rule", () => {
    expect(CreateSavedFoodRequestSchema.parse(validCreate)).toEqual({
      name: "Greek Yogurt",
      referenceAmount: 100,
      referenceUnit: "g",
      defaultServingAmount: null,
      defaultServingLabel: null,
      kcal: 59,
      proteinG: 10,
      carbsG: 3.6,
      fatG: 0.4,
    });

    // Label-only serving is valid for 'serving' unit.
    expect(
      CreateSavedFoodRequestSchema.parse({
        ...validCreate,
        referenceAmount: 1,
        referenceUnit: "serving",
        defaultServingLabel: "  1 bowl  ",
      }).defaultServingLabel,
    ).toBe("1 bowl");

    // Empty label normalizes to null on g/ml foods without requiring amount.
    expect(
      CreateSavedFoodRequestSchema.parse({
        ...validCreate,
        defaultServingLabel: "   ",
      }).defaultServingLabel,
    ).toBeNull();

    // 1A-ii: label without amount fails on g and ml.
    for (const unit of ["g", "ml"] as const) {
      const failed = CreateSavedFoodRequestSchema.safeParse({
        ...validCreate,
        referenceUnit: unit,
        defaultServingLabel: "1 scoop",
      });
      expect(failed.success).toBe(false);
      if (failed.success) {
        throw new Error(`Expected 1A-ii rejection for ${unit}`);
      }
      expect(extractSavedFoodFieldErrors(failed.error).fieldErrors?.defaultServingAmount).toBe(
        DEFAULT_SERVING_AMOUNT_REQUIRED_ERROR,
      );
    }

    // Combining-mark-only name rejected.
    expect(CreateSavedFoodRequestSchema.safeParse({ ...validCreate, name: "\u0301" }).success).toBe(
      false,
    );

    // NFKD expansion pushing normalized_name > 200 chars rejected.
    const expandingName = "½".repeat(SAVED_FOOD_NAME_MAX);
    expect(expandingName.length).toBe(200);
    expect(normalizeSavedFoodName(expandingName).length).toBeGreaterThan(200);
    const overflow = CreateSavedFoodRequestSchema.safeParse({
      ...validCreate,
      name: expandingName,
    });
    expect(overflow.success).toBe(false);
    if (overflow.success) {
      throw new Error("Expected normalized_name overflow rejection");
    }
    expect(extractSavedFoodFieldErrors(overflow.error).fieldErrors?.name).toMatch(/Normalized/);

    const normalized = normalizeCreateSavedFoodPayload(
      CreateSavedFoodRequestSchema.parse({
        ...validCreate,
        name: "  Caffè  ",
        kcal: -0,
        proteinG: -0,
        carbsG: -0,
        fatG: -0,
        defaultServingLabel: "",
      }),
    );
    expect(normalized.name).toBe("Caffè");
    expect(Object.is(normalized.kcal, 0)).toBe(true);
    expect(Object.is(normalized.proteinG, 0)).toBe(true);
    expect(normalized.defaultServingLabel).toBeNull();
  });

  it("keeps omitted fields undefined on UpdateSavedFoodRequestSchema and enforces Amendment #6", () => {
    const parsedNameOnly = UpdateSavedFoodRequestSchema.parse({ name: "  New Oats  " });
    expect(parsedNameOnly).toEqual({ name: "New Oats" });
    expect("defaultServingAmount" in parsedNameOnly).toBe(false);
    expect("defaultServingLabel" in parsedNameOnly).toBe(false);

    const normalizedPatch = normalizeUpdateSavedFoodPayload(parsedNameOnly);
    expect(normalizedPatch).toEqual({ name: "New Oats" });
    expect("defaultServingAmount" in normalizedPatch).toBe(false);

    // Empty string clears label only when explicitly passed.
    expect(UpdateSavedFoodRequestSchema.parse({ defaultServingLabel: "  " })).toEqual({
      defaultServingLabel: null,
    });

    // Amendment #6: omitted referenceUnit MUST pass Zod so existing 'serving' rows can update cleanly.
    expect(
      UpdateSavedFoodRequestSchema.safeParse({
        defaultServingLabel: "1 bowl",
        defaultServingAmount: null,
      }).success,
    ).toBe(true);

    // Explicit g/ml with label and explicit null amount MUST fail at Zod layer.
    const invalidExplicit = UpdateSavedFoodRequestSchema.safeParse({
      referenceUnit: "g",
      defaultServingLabel: "1 scoop",
      defaultServingAmount: null,
    });
    expect(invalidExplicit.success).toBe(false);
    if (invalidExplicit.success) {
      throw new Error("Expected explicit 1A-ii rejection on update");
    }
    expect(
      extractSavedFoodFieldErrors(invalidExplicit.error).fieldErrors?.defaultServingAmount,
    ).toBe(DEFAULT_SERVING_AMOUNT_REQUIRED_ERROR);

    // Empty PATCH and immutable fields rejected.
    const invalidPatches: unknown[] = [
      {},
      { id: "sf-1" },
      { normalizedName: "oats" },
      { createdAt: "2026-06-15T00:00:00.000Z" },
      { updatedAt: "2026-06-15T00:00:00.000Z" },
      { usageCount: 3 },
      { lastUsedAt: null },
      { unknownKey: 1 },
    ];
    for (const candidate of invalidPatches) {
      expect(
        UpdateSavedFoodRequestSchema.safeParse(candidate).success,
        `expected rejection for ${JSON.stringify(candidate)}`,
      ).toBe(false);
    }
  });

  it("validates SavedFoodListResponseSchema strictly", () => {
    expect(
      SavedFoodListResponseSchema.safeParse({
        items: [
          {
            id: "sf-1",
            name: "Large Egg",
            normalizedName: "large egg",
            referenceAmount: 100,
            referenceUnit: "g",
            defaultServingAmount: 55,
            defaultServingLabel: "large egg",
            kcal: 143,
            proteinG: 12.6,
            carbsG: 0.7,
            fatG: 9.5,
            createdAt: "2026-06-15T08:00:00.000Z",
            updatedAt: "2026-06-15T08:00:00.000Z",
            usageCount: 2,
            lastUsedAt: "2026-06-15T09:00:00.000Z",
          },
        ],
      }).success,
    ).toBe(true);

    // Rejects invalid 1A-ii persisted list item.
    expect(
      SavedFoodListResponseSchema.safeParse({
        items: [
          {
            id: "sf-bad",
            name: "Bad",
            normalizedName: "bad",
            referenceAmount: 100,
            referenceUnit: "g",
            defaultServingAmount: null,
            defaultServingLabel: "scoop",
            kcal: 100,
            proteinG: 0,
            carbsG: 0,
            fatG: 0,
            createdAt: "2026-06-15T08:00:00.000Z",
            updatedAt: "2026-06-15T08:00:00.000Z",
            usageCount: 0,
            lastUsedAt: null,
          },
        ],
      }).success,
    ).toBe(false);
  });
});
