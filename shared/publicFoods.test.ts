import { describe, expect, it } from "vite-plus/test";
import { MEAL_ASSUMPTION_MAX } from "./diary.ts";
import {
  PUBLIC_DATASET_DEFAULT_USER_AGENT,
  PublicDatasetAdapterError,
  buildPublicFoodProvenance,
  isBarcodeQuery,
  mapPublicDatasetErrorStatus,
  normalizeOpenFoodFactsProduct,
  normalizeUsdaFood,
  parseStrictFiniteNumber,
  sanitizeOpenFoodFactsUserAgent,
} from "./publicFoods.ts";

describe("shared/publicFoods normalization and helpers", () => {
  it("detects standard 8..14 digit barcode queries only", () => {
    expect(isBarcodeQuery("3017620422003")).toBe(true);
    expect(isBarcodeQuery(" 12345678 ")).toBe(true);
    expect(isBarcodeQuery("1234567")).toBe(false);
    expect(isBarcodeQuery("123456789012345")).toBe(false);
    expect(isBarcodeQuery("301762042200a")).toBe(false);
    expect(isBarcodeQuery("rolled oats")).toBe(false);
  });

  it("sanitizes OPEN_FOOD_FACTS_USER_AGENT against CRLF and non-ASCII values", () => {
    expect(sanitizeOpenFoodFactsUserAgent(undefined)).toBe(PUBLIC_DATASET_DEFAULT_USER_AGENT);
    expect(sanitizeOpenFoodFactsUserAgent("   ")).toBe(PUBLIC_DATASET_DEFAULT_USER_AGENT);
    expect(sanitizeOpenFoodFactsUserAgent("Bad\r\nHeader: inject")).toBe(
      PUBLIC_DATASET_DEFAULT_USER_AGENT,
    );
    expect(sanitizeOpenFoodFactsUserAgent("CaféApp/1.0")).toBe(PUBLIC_DATASET_DEFAULT_USER_AGENT);
    expect(sanitizeOpenFoodFactsUserAgent("a".repeat(201))).toBe(PUBLIC_DATASET_DEFAULT_USER_AGENT);
    expect(sanitizeOpenFoodFactsUserAgent("MyApp/1.0 (ops@example.com)")).toBe(
      "MyApp/1.0 (ops@example.com)",
    );
  });

  it("parses finite numeric strings strictly and normalizes -0 to 0", () => {
    expect(parseStrictFiniteNumber(0)).toBe(0);
    expect(Object.is(parseStrictFiniteNumber(-0), 0)).toBe(true);
    expect(parseStrictFiniteNumber(" 12.5 ")).toBe(12.5);
    expect(Object.is(parseStrictFiniteNumber("-0.0"), 0)).toBe(true);
    expect(parseStrictFiniteNumber("10g")).toBeNull();
    expect(parseStrictFiniteNumber("")).toBeNull();
    expect(parseStrictFiniteNumber(Number.NaN)).toBeNull();
    expect(parseStrictFiniteNumber(Number.POSITIVE_INFINITY)).toBeNull();
    expect(parseStrictFiniteNumber(true)).toBeNull();
  });

  it("normalizes Open Food Facts energy priority, kJ conversion, brands array, and zero-kcal items", () => {
    const kcalPreferred = normalizeOpenFoodFactsProduct({
      code: "3017620422003",
      product_name: "Hazelnut Spread",
      brands: ["Brand A", "Brand B"],
      nutrition_data_per: "100g",
      serving_quantity: 15,
      serving_size: "15 g",
      nutriments: {
        "energy-kcal_100g": 539,
        "energy-kj_100g": 2252,
        energy_100g: 9999,
        proteins_100g: "6.3",
        carbohydrates_100g: 57.5,
        fat_100g: 30.9,
      },
    });
    expect(kcalPreferred).toMatchObject({
      provider: "open_food_facts",
      externalId: "3017620422003",
      name: "Hazelnut Spread",
      brand: "Brand A, Brand B",
      referenceAmount: 100,
      referenceUnit: "g",
      defaultServingAmount: 15,
      defaultServingLabel: "15 g",
      kcal: 539,
      proteinG: 6.3,
      carbsG: 57.5,
      fatG: 30.9,
      incompleteMacros: false,
    });

    const fromExplicitKj = normalizeOpenFoodFactsProduct({
      code: "111",
      product_name: "Rolled Oats",
      brands: "Mill",
      nutriments: {
        "energy-kj_100g": 1628,
        proteins_100g: 16.9,
        carbohydrates_100g: 66.3,
        fat_100g: 6.9,
      },
    });
    expect(fromExplicitKj?.kcal).toBe(Math.round(1628 / 4.184));

    const fromGenericEnergyDefaultKj = normalizeOpenFoodFactsProduct({
      code: "112",
      product_name: "Bread",
      nutriments: {
        energy_100g: 1046,
        proteins_100g: 8,
        carbohydrates_100g: 49,
        fat_100g: 2,
      },
    });
    expect(fromGenericEnergyDefaultKj?.kcal).toBe(Math.round(1046 / 4.184));

    const fromGenericEnergyExplicitKcal = normalizeOpenFoodFactsProduct({
      code: "113",
      product_name: "Pasta",
      nutriments: {
        energy_100g: 350,
        energy_unit: "kcal",
        proteins_100g: 12,
        carbohydrates_100g: 72,
        fat_100g: 1.5,
      },
    });
    expect(fromGenericEnergyExplicitKcal?.kcal).toBe(350);

    const zeroKcalWater = normalizeOpenFoodFactsProduct({
      code: "114",
      product_name: "Sparkling Water",
      nutrition_data_per: "100ml",
      nutriments: {
        "energy-kcal_100g": 0,
        proteins_100g: 0,
        carbohydrates_100g: 0,
        fat_100g: 0,
      },
    });
    expect(zeroKcalWater).toMatchObject({
      referenceUnit: "ml",
      kcal: 0,
      incompleteMacros: false,
    });
  });

  it("enforces OFF unit priority, serving-only rejection, CHECK serving invariant, and missing/negative filtering", () => {
    expect(
      normalizeOpenFoodFactsProduct({
        code: "200",
        product_name: "Serving Only Cookie",
        nutrition_data_per: "serving",
        nutriments: {
          "energy-kcal_serving": 120,
          proteins_serving: 2,
        },
      }),
    ).toBeNull();

    const mlFallback = normalizeOpenFoodFactsProduct({
      code: "201",
      product_name: "Orange Juice",
      quantity: "1 L",
      serving_size: "1 glass",
      nutriments: {
        "energy-kcal_100g": 45,
        proteins_100g: 0.7,
      },
    });
    expect(mlFallback).toMatchObject({
      referenceUnit: "ml",
      defaultServingAmount: null,
      defaultServingLabel: null,
      incompleteMacros: true,
    });

    const conflictingUnitServing = normalizeOpenFoodFactsProduct({
      code: "202",
      product_name: "Syrup",
      nutrition_data_per: "100ml",
      serving_quantity: 20,
      serving_size: "20 g",
      nutriments: {
        "energy-kcal_100g": 300,
        carbohydrates_100g: 75,
      },
    });
    expect(conflictingUnitServing?.defaultServingAmount).toBeNull();
    expect(conflictingUnitServing?.defaultServingLabel).toBeNull();

    expect(
      normalizeOpenFoodFactsProduct({
        code: "203",
        product_name: "Negative Fat Item",
        nutriments: { "energy-kcal_100g": 100, fat_100g: -1 },
      }),
    ).toBeNull();

    expect(
      normalizeOpenFoodFactsProduct({
        code: "204",
        product_name: "Missing Energy Item",
        nutriments: { proteins_100g: 10 },
      }),
    ).toBeNull();
  });

  it("applies differentiated sanity caps for 100 g vs 100 ml", () => {
    const denseLiquidAllowed = normalizeOpenFoodFactsProduct({
      code: "300",
      product_name: "Dense Syrup",
      nutrition_data_per: "100ml",
      nutriments: {
        "energy-kcal_100g": 1150,
        carbohydrates_100g: 130,
        proteins_100g: 0,
        fat_100g: 0,
      },
    });
    expect(denseLiquidAllowed).not.toBeNull();
    expect(denseLiquidAllowed?.kcal).toBe(1150);

    const denseSolidRejected = normalizeOpenFoodFactsProduct({
      code: "301",
      product_name: "Invalid Solid",
      nutrition_data_per: "100g",
      nutriments: {
        "energy-kcal_100g": 1150,
        carbohydrates_100g: 130,
        proteins_100g: 0,
        fat_100g: 0,
      },
    });
    expect(denseSolidRejected).toBeNull();

    const extremeLiquidRejected = normalizeOpenFoodFactsProduct({
      code: "302",
      product_name: "Junk Liquid",
      nutrition_data_per: "100ml",
      nutriments: {
        "energy-kcal_100g": 1251,
        carbohydrates_100g: 10,
      },
    });
    expect(extremeLiquidRejected).toBeNull();
  });

  it("normalizes USDA FoodData Central foods with energy ID fallback 1008 -> 2047 -> 2048 -> 1062", () => {
    const from1008 = normalizeUsdaFood({
      fdcId: 173944,
      description: "Bananas, raw",
      brandOwner: "USDA",
      servingSize: 118,
      servingSizeUnit: "g",
      householdServingFullText: "1 medium",
      foodNutrients: [
        { nutrientId: 1008, unitName: "KCAL", value: 89 },
        { nutrientId: 1003, unitName: "G", value: 1.09 },
        { nutrientId: 1005, unitName: "G", value: 22.8 },
        { nutrientId: 1004, unitName: "G", value: 0.33 },
      ],
    });
    expect(from1008).toMatchObject({
      provider: "usda_fdc",
      externalId: "173944",
      name: "Bananas, raw",
      brand: "USDA",
      referenceUnit: "g",
      defaultServingAmount: 118,
      defaultServingLabel: "1 medium",
      kcal: 89,
      proteinG: 1.1,
      carbsG: 22.8,
      fatG: 0.3,
      incompleteMacros: false,
    });

    const from1062 = normalizeUsdaFood({
      fdcId: 200001,
      description: "Olive Oil",
      servingSizeUnit: "ml",
      foodNutrients: [
        { nutrientId: 1062, unitName: "KJ", value: 3447 },
        { nutrientId: 1004, unitName: "G", value: 91.6 },
      ],
    });
    expect(from1062).toMatchObject({
      referenceUnit: "ml",
      kcal: Math.round(3447 / 4.184),
      fatG: 91.6,
      incompleteMacros: true,
    });

    expect(
      normalizeUsdaFood({
        fdcId: 200002,
        description: "Negative Energy",
        foodNutrients: [{ nutrientId: 1008, unitName: "KCAL", value: -10 }],
      }),
    ).toBeNull();
  });

  it("maps adapter error codes to HTTP status and bounds provenance strings", () => {
    expect(
      mapPublicDatasetErrorStatus(
        new PublicDatasetAdapterError("open_food_facts", "rate_limited", "Limit"),
      ),
    ).toBe(429);
    expect(
      mapPublicDatasetErrorStatus(
        new PublicDatasetAdapterError("open_food_facts", "timeout", "Timeout"),
      ),
    ).toBe(504);
    expect(
      mapPublicDatasetErrorStatus(
        new PublicDatasetAdapterError("open_food_facts", "invalid_output", "Bad"),
      ),
    ).toBe(502);
    expect(
      mapPublicDatasetErrorStatus(
        new PublicDatasetAdapterError("usda_fdc", "provider_not_configured", "Missing"),
      ),
    ).toBe(503);
    expect(
      mapPublicDatasetErrorStatus(
        new PublicDatasetAdapterError("usda_fdc", "upstream_unavailable", "Bad", undefined, 404),
      ),
    ).toBe(502);

    const provenance = buildPublicFoodProvenance(
      {
        provider: "open_food_facts",
        externalId: "3017620422003",
        referenceUnit: "g",
      },
      150,
    );
    expect(provenance).toBe("Open Food Facts #3017620422003 (scaled from 100 g to 150 g)");
    expect(provenance.length).toBeLessThanOrEqual(MEAL_ASSUMPTION_MAX);
  });
});
