import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_USER_SETTINGS,
  UpdateSettingsRequestSchema,
  UserSettingsSchema,
  extractSettingsFieldErrors,
  normalizeSettingsPayload,
} from "./settings.ts";
import {
  getSupportedTimeZones,
  groupTimeZonesByRegion,
  isMappedCanonicalTimeZone,
  isValidIanaTimeZone,
  normalizeBrowserTimeZone,
} from "./timezone.ts";

describe("shared timezone helpers", () => {
  it("accepts UTC and canonical IANA zones and rejects invalid or alias names", () => {
    expect(isValidIanaTimeZone("UTC")).toBe(true);
    expect(isValidIanaTimeZone("Europe/Rome")).toBe(true);
    expect(isValidIanaTimeZone("America/New_York")).toBe(true);

    for (const invalid of [
      "",
      " UTC ",
      "utc",
      "europe/rome",
      "Etc/UTC",
      "Etc/GMT",
      "GMT",
      "US/Eastern",
      "UTC+2",
      "+02:00",
      "Invalid/Zone",
    ]) {
      expect(isValidIanaTimeZone(invalid), `expected ${invalid} to be rejected`).toBe(false);
    }
  });

  it("returns unique supported time zones starting with UTC", () => {
    const zones = getSupportedTimeZones();
    expect(zones[0]).toBe("UTC");
    expect(new Set(zones).size).toBe(zones.length);
    expect(zones).toContain("Europe/Rome");
    expect(zones).toContain("America/New_York");
  });

  it("normalizes modern browser IANA aliases directly and ignores prototype keys", () => {
    expect(normalizeBrowserTimeZone("Etc/UTC")).toBe("UTC");
    expect(normalizeBrowserTimeZone("Europe/Kyiv")).toBe("Europe/Kiev");
    expect(normalizeBrowserTimeZone("Asia/Kolkata")).toBe("Asia/Calcutta");
    expect(normalizeBrowserTimeZone("UTC")).toBe("UTC");
    expect(normalizeBrowserTimeZone("Europe/Rome")).toBe("Europe/Rome");
    expect(normalizeBrowserTimeZone("toString")).toBeNull();
    expect(normalizeBrowserTimeZone("constructor")).toBeNull();
    expect(normalizeBrowserTimeZone("Invalid/Zone")).toBeNull();
    expect(normalizeBrowserTimeZone("")).toBeNull();

    expect(isMappedCanonicalTimeZone("UTC")).toBe(true);
    expect(isMappedCanonicalTimeZone("Europe/Kiev")).toBe(true);
    expect(isMappedCanonicalTimeZone("Asia/Calcutta")).toBe(true);
    expect(isMappedCanonicalTimeZone("Europe/Kyiv")).toBe(false);
    expect(isMappedCanonicalTimeZone("Mars/Olympus")).toBe(false);
  });

  it("groups zones by region with UTC first and preserves extra persisted zones", () => {
    const groups = groupTimeZonesByRegion(
      ["Europe/Rome", "America/New_York", "UTC", "Europe/Berlin"],
      ["Europe/Kyiv"],
    );

    expect(groups.map((group) => group.region)).toEqual(["UTC", "America", "Europe"]);
    expect(groups[0]?.zones).toEqual(["UTC"]);
    expect(groups[1]?.zones).toEqual(["America/New_York"]);
    expect(groups[2]?.zones).toEqual(["Europe/Berlin", "Europe/Kyiv", "Europe/Rome"]);
  });
});

describe("shared settings Zod v4 schemas", () => {
  const validPayload = {
    dailyKcalTarget: 2000,
    dailyProteinTargetG: 150.5,
    dailyCarbsTargetG: 220,
    dailyFatTargetG: 70,
    dailyWaterTargetMl: 2000,
    timezone: "UTC",
    defaultEstimationMode: "hybrid" as const,
    enablePublicDatasets: false,
  };

  it("accepts boundary values and all Estimation Modes", () => {
    expect(
      UpdateSettingsRequestSchema.parse({
        dailyKcalTarget: 1,
        dailyProteinTargetG: 0,
        dailyCarbsTargetG: 0,
        dailyFatTargetG: 0,
        dailyWaterTargetMl: 0,
        timezone: "UTC",
        defaultEstimationMode: "manual",
        enablePublicDatasets: false,
      }),
    ).toMatchObject({ dailyKcalTarget: 1, dailyWaterTargetMl: 0, defaultEstimationMode: "manual" });

    expect(
      UpdateSettingsRequestSchema.parse({
        dailyKcalTarget: 20000,
        dailyProteinTargetG: 1000,
        dailyCarbsTargetG: 1500,
        dailyFatTargetG: 500,
        dailyWaterTargetMl: 15000,
        timezone: "Europe/Rome",
        defaultEstimationMode: "ai_only",
        enablePublicDatasets: true,
      }),
    ).toMatchObject({
      dailyKcalTarget: 20000,
      dailyProteinTargetG: 1000,
      dailyCarbsTargetG: 1500,
      dailyFatTargetG: 500,
      dailyWaterTargetMl: 15000,
      timezone: "Europe/Rome",
      defaultEstimationMode: "ai_only",
      enablePublicDatasets: true,
    });

    expect(UpdateSettingsRequestSchema.safeParse(validPayload).success).toBe(true);
  });

  it("rejects out-of-range, non-integer kcal/water, non-finite, invalid mode/timezone, and unknown keys", () => {
    const invalidCases: unknown[] = [
      { ...validPayload, dailyKcalTarget: 0 },
      { ...validPayload, dailyKcalTarget: -1 },
      { ...validPayload, dailyKcalTarget: 20001 },
      { ...validPayload, dailyKcalTarget: 2000.5 },
      { ...validPayload, dailyProteinTargetG: -0.1 },
      { ...validPayload, dailyProteinTargetG: 1000.1 },
      { ...validPayload, dailyCarbsTargetG: -1 },
      { ...validPayload, dailyCarbsTargetG: 1500.1 },
      { ...validPayload, dailyFatTargetG: -1 },
      { ...validPayload, dailyFatTargetG: 500.1 },
      { ...validPayload, dailyWaterTargetMl: -1 },
      { ...validPayload, dailyWaterTargetMl: 15001 },
      { ...validPayload, dailyWaterTargetMl: 500.5 },
      { ...validPayload, dailyProteinTargetG: Number.NaN },
      { ...validPayload, dailyCarbsTargetG: Number.POSITIVE_INFINITY },
      { ...validPayload, timezone: "Invalid/Zone" },
      { ...validPayload, timezone: "Etc/UTC" },
      { ...validPayload, defaultEstimationMode: "auto" },
      { ...validPayload, enablePublicDatasets: "true" },
      { ...validPayload, enablePublicDatasets: 1 },
      { ...validPayload, enablePublicDatasets: undefined },
      { ...validPayload, id: 1 },
      { ...validPayload, updatedAt: "2026-12-20T12:00:00.000Z" },
      { ...validPayload, extra: "nope" },
    ];

    for (const candidate of invalidCases) {
      expect(
        UpdateSettingsRequestSchema.safeParse(candidate).success,
        `expected payload to fail: ${JSON.stringify(candidate)}`,
      ).toBe(false);
    }
  });

  it("validates UserSettings structurally for cross-engine timezones while keeping UpdateSettingsRequestSchema strict", () => {
    expect(DEFAULT_USER_SETTINGS.timezone).toBe("UTC");
    expect(DEFAULT_USER_SETTINGS.enablePublicDatasets).toBe(false);
    expect(DEFAULT_USER_SETTINGS.updatedAt).toBeNull();
    expect(UserSettingsSchema.safeParse(DEFAULT_USER_SETTINGS).success).toBe(true);
    expect(
      UserSettingsSchema.safeParse({
        ...validPayload,
        updatedAt: "2026-12-20T12:34:56.789Z",
      }).success,
    ).toBe(true);
    expect(
      UserSettingsSchema.safeParse({
        ...validPayload,
        timezone: "Europe/Kyiv",
        updatedAt: "2026-12-20T12:34:56.789Z",
      }).success,
    ).toBe(true);
    expect(
      UserSettingsSchema.safeParse({
        ...validPayload,
        timezone: "Custom/PersistedZone",
        updatedAt: "2026-12-20T12:34:56.789Z",
      }).success,
    ).toBe(true);
    expect(
      UpdateSettingsRequestSchema.safeParse({
        ...validPayload,
        timezone: "Europe/Kyiv",
      }).success,
    ).toBe(false);
    expect(
      UpdateSettingsRequestSchema.safeParse({
        ...validPayload,
        timezone: "Custom/PersistedZone",
      }).success,
    ).toBe(false);
    expect(
      UserSettingsSchema.safeParse({
        ...validPayload,
        timezone: "",
        updatedAt: null,
      }).success,
    ).toBe(false);
    expect(
      UserSettingsSchema.safeParse({
        ...validPayload,
        timezone: 123,
        updatedAt: null,
      }).success,
    ).toBe(false);
    expect(
      UserSettingsSchema.safeParse({
        ...validPayload,
        timezone: "a".repeat(101),
        updatedAt: null,
      }).success,
    ).toBe(false);
    expect(
      UserSettingsSchema.safeParse({
        ...validPayload,
        updatedAt: "not-a-date",
      }).success,
    ).toBe(false);
    expect(
      UserSettingsSchema.safeParse({
        ...validPayload,
        updatedAt: null,
        extra: true,
      }).success,
    ).toBe(false);
  });

  it("extracts per-field validation errors and omits fieldErrors for unknown keys only", () => {
    const fieldResult = UpdateSettingsRequestSchema.safeParse({
      ...validPayload,
      dailyKcalTarget: 0,
      timezone: "Invalid/Zone",
    });
    expect(fieldResult.success).toBe(false);
    if (fieldResult.success) {
      throw new Error("Expected validation failure for field errors");
    }
    const fieldFormatted = extractSettingsFieldErrors(fieldResult.error);
    expect(fieldFormatted.error).toBeTruthy();
    expect(fieldFormatted.fieldErrors?.dailyKcalTarget).toBeTruthy();
    expect(fieldFormatted.fieldErrors?.timezone).toBeTruthy();

    const unknownResult = UpdateSettingsRequestSchema.safeParse({
      ...validPayload,
      foo: 1,
    });
    expect(unknownResult.success).toBe(false);
    if (unknownResult.success) {
      throw new Error("Expected validation failure for unknown key");
    }
    const unknownFormatted = extractSettingsFieldErrors(unknownResult.error);
    expect(unknownFormatted.error).toBeTruthy();
    expect(unknownFormatted.fieldErrors).toBeUndefined();
  });

  it("normalizes -0 to 0 in macro and water fields", () => {
    const normalized = normalizeSettingsPayload({
      ...validPayload,
      dailyProteinTargetG: -0,
      dailyCarbsTargetG: -0,
      dailyFatTargetG: -0,
      dailyWaterTargetMl: -0,
    });
    expect(Object.is(normalized.dailyProteinTargetG, 0)).toBe(true);
    expect(Object.is(normalized.dailyCarbsTargetG, 0)).toBe(true);
    expect(Object.is(normalized.dailyFatTargetG, 0)).toBe(true);
    expect(Object.is(normalized.dailyWaterTargetMl, 0)).toBe(true);
  });
});
