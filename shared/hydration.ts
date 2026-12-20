import { z } from "zod";
import {
  CLIENT_REQUEST_ID_MAX,
  ClientRequestIdSchema,
  ENTRY_ID_MAX,
  IsoDateSchema,
  canonicalizeIsoDateTime,
  compareTimestampedEntries,
  createEntryIdSchema,
  type TimestampedEntryLike,
} from "./primitives.ts";

export const HYDRATION_SOURCES = ["quick_add", "manual", "estimated"] as const;
export const HYDRATION_AMOUNT_MIN_ML = 1;
export const HYDRATION_AMOUNT_MAX_ML = 10000;
export const HYDRATION_ID_MAX = ENTRY_ID_MAX;

export const HYDRATION_FIELDS = [
  "clientRequestId",
  "entryDate",
  "loggedAt",
  "amountMl",
  "source",
] as const;

export type HydrationField = (typeof HYDRATION_FIELDS)[number];
export type HydrationFieldErrors = Partial<Record<HydrationField, string>>;

const HYDRATION_FIELD_SET: ReadonlySet<string> = new Set<string>(HYDRATION_FIELDS);

export const HydrationIdSchema = createEntryIdSchema("Hydration");

export const HydrationSourceSchema = z.enum(HYDRATION_SOURCES, {
  error: "Hydration source must be quick_add, manual, or estimated.",
});
export type HydrationSource = z.infer<typeof HydrationSourceSchema>;

const hydrationAmountMlSchema = z
  .number({ error: "Enter a whole number for milliliters." })
  .int("Amount must be a whole number of milliliters.")
  .min(
    HYDRATION_AMOUNT_MIN_ML,
    `Amount must be between ${HYDRATION_AMOUNT_MIN_ML} and ${HYDRATION_AMOUNT_MAX_ML} ml.`,
  )
  .max(
    HYDRATION_AMOUNT_MAX_ML,
    `Amount must be between ${HYDRATION_AMOUNT_MIN_ML} and ${HYDRATION_AMOUNT_MAX_ML} ml.`,
  );

export const HydrationEntrySchema = z.strictObject({
  id: HydrationIdSchema,
  clientRequestId: z.string().min(1).max(CLIENT_REQUEST_ID_MAX),
  entryDate: IsoDateSchema,
  loggedAt: z.iso.datetime(),
  amountMl: hydrationAmountMlSchema,
  source: HydrationSourceSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type HydrationEntry = z.infer<typeof HydrationEntrySchema>;

export const CreateHydrationRequestSchema = z.strictObject({
  clientRequestId: ClientRequestIdSchema,
  entryDate: IsoDateSchema,
  loggedAt: z.iso
    .datetime({ error: "Logged timestamp must be an ISO-8601 UTC datetime." })
    .optional(),
  amountMl: hydrationAmountMlSchema,
  source: HydrationSourceSchema.optional().default("manual"),
});
export type CreateHydrationRequest = z.input<typeof CreateHydrationRequestSchema>;
export type ParsedCreateHydrationRequest = z.output<typeof CreateHydrationRequestSchema>;

export const UpdateHydrationRequestSchema = z
  .strictObject({
    amountMl: hydrationAmountMlSchema.optional(),
    entryDate: IsoDateSchema.optional(),
    loggedAt: z.iso
      .datetime({ error: "Logged timestamp must be an ISO-8601 UTC datetime." })
      .optional(),
  })
  .refine((data) => Object.values(data).some((value) => value !== undefined), {
    message: "Provide at least one field to update.",
  });
export type UpdateHydrationRequest = z.input<typeof UpdateHydrationRequestSchema>;
export type ParsedUpdateHydrationRequest = z.output<typeof UpdateHydrationRequestSchema>;

export const DeleteHydrationResponseSchema = z.strictObject({
  ok: z.literal(true),
  id: HydrationIdSchema,
});

/**
 * Canonicalizes ISO UTC timestamps and preserves trimmed clientRequestId on creation payloads.
 */
export function normalizeCreateHydrationPayload(
  input: ParsedCreateHydrationRequest,
): ParsedCreateHydrationRequest {
  return {
    ...input,
    clientRequestId: input.clientRequestId.trim(),
    ...(input.loggedAt !== undefined ? { loggedAt: canonicalizeIsoDateTime(input.loggedAt) } : {}),
  };
}

/**
 * Canonicalizes ISO UTC timestamps on hydration update payloads.
 */
export function normalizeUpdateHydrationPayload(
  input: ParsedUpdateHydrationRequest,
): ParsedUpdateHydrationRequest {
  const normalized: ParsedUpdateHydrationRequest = {};
  if (input.amountMl !== undefined) normalized.amountMl = input.amountMl;
  if (input.entryDate !== undefined) normalized.entryDate = input.entryDate;
  if (input.loggedAt !== undefined) {
    normalized.loggedAt = canonicalizeIsoDateTime(input.loggedAt);
  }
  return normalized;
}

/**
 * Converts a ZodError from hydration schemas into a 400 payload with optional per-field errors.
 */
export function extractHydrationFieldErrors(error: z.ZodError): {
  error: string;
  fieldErrors?: HydrationFieldErrors;
} {
  const fieldErrors: HydrationFieldErrors = {};
  let hasFieldError = false;

  for (const issue of error.issues) {
    const key = issue.path[0];
    if (typeof key === "string" && HYDRATION_FIELD_SET.has(key)) {
      const field = key as HydrationField;
      if (!fieldErrors[field]) {
        fieldErrors[field] = issue.message;
        hasFieldError = true;
      }
    }
  }

  const summary = error.issues[0]?.message ?? "Invalid hydration payload.";
  return hasFieldError ? { error: summary, fieldErrors } : { error: summary };
}

/**
 * Deterministic comparator matching SQL ORDER BY logged_at ASC, created_at ASC, id ASC.
 */
export function compareHydrationEntries(a: TimestampedEntryLike, b: TimestampedEntryLike): number {
  return compareTimestampedEntries(a, b);
}
