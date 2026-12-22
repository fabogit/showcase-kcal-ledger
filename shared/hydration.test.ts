import { describe, expect, it } from "vite-plus/test";
import {
  CreateHydrationRequestSchema,
  DeleteHydrationResponseSchema,
  HydrationEntrySchema,
  HydrationIdSchema,
  UpdateHydrationRequestSchema,
  compareHydrationEntries,
  extractHydrationFieldErrors,
  normalizeCreateHydrationPayload,
  normalizeUpdateHydrationPayload,
} from "./hydration.ts";

describe("shared hydration Zod v4 schemas", () => {
  const validCreatePayload = {
    clientRequestId: "11111111-1111-4111-8111-111111111111",
    entryDate: "2026-06-15",
    amountMl: 250,
  };

  it("validates HydrationIdSchema strictly", () => {
    expect(HydrationIdSchema.safeParse("hyd-123").success).toBe(true);
    expect(HydrationIdSchema.safeParse("11111111-1111-4111-8111-111111111111").success).toBe(true);
    expect(HydrationIdSchema.safeParse("").success).toBe(false);
    expect(HydrationIdSchema.safeParse("   ").success).toBe(false);
    expect(HydrationIdSchema.safeParse("has space").success).toBe(false);
    expect(HydrationIdSchema.safeParse("a".repeat(129)).success).toBe(false);
  });

  it("applies CreateHydrationRequestSchema defaults, trims clientRequestId, and rejects invalid payloads", () => {
    const parsed = CreateHydrationRequestSchema.parse({
      ...validCreatePayload,
      clientRequestId: "  11111111-1111-4111-8111-111111111111  ",
    });
    expect(parsed).toEqual({
      clientRequestId: "11111111-1111-4111-8111-111111111111",
      entryDate: "2026-06-15",
      amountMl: 250,
      source: "manual",
    });

    expect(
      CreateHydrationRequestSchema.parse({
        ...validCreatePayload,
        source: "quick_add",
        loggedAt: "2026-06-15T08:00:00Z",
      }),
    ).toMatchObject({
      source: "quick_add",
      loggedAt: "2026-06-15T08:00:00Z",
    });

    const invalidCases: unknown[] = [
      { ...validCreatePayload, clientRequestId: "   " },
      { ...validCreatePayload, entryDate: "2026-02-31" },
      { ...validCreatePayload, amountMl: 0 },
      { ...validCreatePayload, amountMl: -10 },
      { ...validCreatePayload, amountMl: 10001 },
      { ...validCreatePayload, amountMl: 250.5 },
      { ...validCreatePayload, amountMl: "250" },
      { ...validCreatePayload, source: "ai" },
      { ...validCreatePayload, loggedAt: "not-a-datetime" },
      { ...validCreatePayload, unknownField: true },
    ];

    for (const candidate of invalidCases) {
      expect(
        CreateHydrationRequestSchema.safeParse(candidate).success,
        `expected invalid payload: ${JSON.stringify(candidate)}`,
      ).toBe(false);
    }
  });

  it("validates partial UpdateHydrationRequestSchema and rejects empty or immutable fields", () => {
    expect(UpdateHydrationRequestSchema.parse({ amountMl: 500 })).toEqual({ amountMl: 500 });
    expect(
      UpdateHydrationRequestSchema.parse({
        entryDate: "2026-06-14",
        loggedAt: "2026-06-14T09:15:00Z",
      }),
    ).toEqual({
      entryDate: "2026-06-14",
      loggedAt: "2026-06-14T09:15:00Z",
    });

    const invalidUpdates: unknown[] = [
      {},
      { amountMl: undefined },
      { id: "other" },
      { clientRequestId: "other" },
      { source: "quick_add" },
      { createdAt: "2026-06-15T00:00:00.000Z" },
      { updatedAt: "2026-06-15T00:00:00.000Z" },
      { amountMl: 0 },
      { amountMl: 10001 },
      { amountMl: 100.5 },
      { entryDate: "2026-02-31" },
      { loggedAt: "invalid" },
    ];

    for (const candidate of invalidUpdates) {
      expect(
        UpdateHydrationRequestSchema.safeParse(candidate).success,
        `expected invalid patch: ${JSON.stringify(candidate)}`,
      ).toBe(false);
    }
  });

  it("validates HydrationEntrySchema and DeleteHydrationResponseSchema strictly", () => {
    expect(
      HydrationEntrySchema.safeParse({
        id: "hyd-1",
        clientRequestId: "11111111-1111-4111-8111-111111111111",
        entryDate: "2026-06-15",
        loggedAt: "2026-06-15T08:00:00.000Z",
        amountMl: 250,
        source: "quick_add",
        createdAt: "2026-06-15T08:00:00.000Z",
        updatedAt: "2026-06-15T08:00:00.000Z",
      }).success,
    ).toBe(true);

    expect(DeleteHydrationResponseSchema.safeParse({ ok: true, id: "hyd-1" }).success).toBe(true);
    expect(DeleteHydrationResponseSchema.safeParse({ ok: false, id: "hyd-1" }).success).toBe(false);
  });

  it("canonicalizes loggedAt timestamps, extracts fieldErrors, and compares deterministically", () => {
    const normalizedCreate = normalizeCreateHydrationPayload(
      CreateHydrationRequestSchema.parse({
        ...validCreatePayload,
        loggedAt: "2026-06-15T08:00:00Z",
      }),
    );
    expect(normalizedCreate.loggedAt).toBe("2026-06-15T08:00:00.000Z");

    const normalizedUpdate = normalizeUpdateHydrationPayload(
      UpdateHydrationRequestSchema.parse({
        loggedAt: "2026-06-15T08:00:00Z",
      }),
    );
    expect(normalizedUpdate.loggedAt).toBe("2026-06-15T08:00:00.000Z");

    if (!normalizedCreate.loggedAt) {
      throw new Error("Expected canonical loggedAt");
    }

    expect(
      compareHydrationEntries(
        {
          id: "earlier",
          loggedAt: normalizedCreate.loggedAt,
          createdAt: "2026-06-15T08:00:00.000Z",
        },
        {
          id: "later",
          loggedAt: "2026-06-15T08:00:00.500Z",
          createdAt: "2026-06-15T08:00:00.000Z",
        },
      ),
    ).toBe(-1);

    const ordered = [
      {
        id: "b",
        loggedAt: "2026-06-15T08:00:00.000Z",
        createdAt: "2026-06-15T08:00:00.000Z",
      },
      {
        id: "a",
        loggedAt: "2026-06-15T08:00:00.000Z",
        createdAt: "2026-06-15T08:00:00.000Z",
      },
      {
        id: "c",
        loggedAt: "2026-06-15T08:00:00.000Z",
        createdAt: "2026-06-15T07:59:59.000Z",
      },
    ].sort(compareHydrationEntries);

    expect(ordered.map((entry) => entry.id)).toEqual(["c", "a", "b"]);

    const failed = CreateHydrationRequestSchema.safeParse({
      ...validCreatePayload,
      amountMl: 0,
      entryDate: "2026-02-31",
    });
    expect(failed.success).toBe(false);
    if (failed.success) {
      throw new Error("Expected failure");
    }
    const extracted = extractHydrationFieldErrors(failed.error);
    expect(extracted.fieldErrors?.amountMl).toBeTruthy();
    expect(extracted.fieldErrors?.entryDate).toBeTruthy();
  });
});
