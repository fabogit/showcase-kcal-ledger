import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import {
  LoginRequestSchema,
  type AuthStatusResponse,
  type LoginSuccessResponse,
} from "../shared/auth.ts";
import {
  CreateMealRequestSchema,
  IsoDateSchema,
  MealIdSchema,
  UpdateMealRequestSchema,
  extractMealFieldErrors,
} from "../shared/diary.ts";
import {
  ESTIMATION_MAX_CANDIDATES,
  EstimateMealRequestSchema,
  EstimationProviderError,
  createEstimationProviderRegistry,
  type EstimationProvider,
} from "../shared/estimation.ts";
import { mapEstimationErrorStatus } from "../shared/estimationProviders.ts";
import {
  CreateHydrationRequestSchema,
  HydrationIdSchema,
  UpdateHydrationRequestSchema,
  extractHydrationFieldErrors,
} from "../shared/hydration.ts";
import {
  CreateSavedFoodRequestSchema,
  SAVED_FOOD_SEARCH_MAX,
  SavedFoodIdSchema,
  UpdateSavedFoodRequestSchema,
  extractSavedFoodFieldErrors,
} from "../shared/savedFoods.ts";
import {
  PUBLIC_DATASETS_DISABLED_MESSAGE,
  PUBLIC_DATASET_LIMIT_DEFAULT,
  PUBLIC_DATASET_QUERY_MAX,
  PublicDatasetAdapterError,
  PublicDatasetProviderFilterSchema,
  PublicDatasetSearchRequestSchema,
  mapPublicDatasetErrorStatus,
} from "../shared/publicFoods.ts";
import { UpdateSettingsRequestSchema, extractSettingsFieldErrors } from "../shared/settings.ts";
import { hmacClientIp, verifyPassphrase } from "./auth/crypto.ts";
import { isLocalHttpRequest } from "./auth/encoding.ts";
import { claimRateLimitSlot, releaseRateLimitOnSuccess } from "./auth/rateLimit.ts";
import { clearOwnerSession, issueOwnerSession, verifyOwnerSession } from "./auth/session.ts";
import { createOpenFoodFactsAdapter } from "./datasets/openFoodFacts.ts";
import { executePublicDatasetSearch } from "./datasets/service.ts";
import type { PublicDatasetAdapter } from "./datasets/types.ts";
import { createUsdaFdcAdapter } from "./datasets/usdaFdc.ts";
import { createMealEntry, deleteMealEntry, getDailyDiary, updateMealEntry } from "./diary.ts";
import {
  getConfiguredAuthSecrets,
  getConfiguredGeminiConfig,
  getConfiguredOpenFoodFactsUserAgent,
  getConfiguredUsdaFdcApiKey,
  type AppBindings,
} from "./env.ts";
import { createGeminiFetchClient, type GeminiStructuredClient } from "./estimation/geminiClient.ts";
import {
  GEMINI_PROVIDER_ID,
  GeminiEstimationProvider,
  HYBRID_PROVIDER_ID,
  HybridEstimationProvider,
  MANUAL_PROVIDER_ID,
  ManualFallbackProvider,
  SavedFoodScaleOverflowError,
} from "./estimation/providers.ts";
import { createHydrationEntry, deleteHydrationEntry, updateHydrationEntry } from "./hydration.ts";
import { csrfGuard } from "./middleware/csrf.ts";
import { requireOwner } from "./middleware/requireOwner.ts";
import {
  DEFAULT_SERVING_AMOUNT_REQUIRED_ERROR,
  SAVED_FOOD_DUPLICATE_NAME_ERROR,
  createSavedFood,
  deleteSavedFood,
  findSavedFoodByNormalizedName,
  listSavedFoods,
  listTopSavedFoods,
  updateSavedFood,
} from "./savedFoods.ts";
import { getOwnerSettings, upsertOwnerSettings } from "./settings.ts";

function extractClientIp(request: Request): string | null {
  const cfIp = request.headers.get("CF-Connecting-IP")?.trim();
  if (cfIp) {
    return cfIp;
  }
  if (isLocalHttpRequest(request.url)) {
    return "127.0.0.1";
  }
  return null;
}

function rateLimitedResponse(
  c: Context<{ Bindings: AppBindings }>,
  retryAfterSeconds: number,
): Response {
  c.header("Retry-After", String(retryAfterSeconds));
  return c.json(
    {
      error: "Too many failed attempts. Try again later.",
      retryAfterSeconds,
    },
    429,
  );
}

const MAX_JSON_BODY_BYTES = 4 * 1024;
const MAX_MEAL_JSON_BODY_BYTES = 8 * 1024;

const jsonBodyLimit = bodyLimit({
  maxSize: MAX_JSON_BODY_BYTES,
  onError: (c) => c.json({ error: "Request body too large" }, 413),
});

const mealBodyLimit = bodyLimit({
  maxSize: MAX_MEAL_JSON_BODY_BYTES,
  onError: (c) => c.json({ error: "Request body too large" }, 413),
});

export interface CreateAppOptions {
  readonly createGeminiClient?: (apiKey: string) => GeminiStructuredClient;
  readonly createPublicDatasetAdapters?: (env: AppBindings) => readonly PublicDatasetAdapter[];
}

function buildDefaultPublicDatasetAdapters(env: AppBindings): readonly PublicDatasetAdapter[] {
  const adapters: PublicDatasetAdapter[] = [
    createOpenFoodFactsAdapter({
      userAgent: getConfiguredOpenFoodFactsUserAgent(env),
    }),
  ];
  const usdaApiKey = getConfiguredUsdaFdcApiKey(env);
  if (usdaApiKey) {
    adapters.push(createUsdaFdcAdapter({ apiKey: usdaApiKey }));
  }
  return adapters;
}

/**
 * Builds the Kcal Ledger Hono Worker application.
 */
export function createApp(options: CreateAppOptions = {}): Hono<{ Bindings: AppBindings }> {
  const buildGeminiClient =
    options.createGeminiClient ?? ((apiKey: string) => createGeminiFetchClient({ apiKey }));
  const buildPublicDatasetAdapters =
    options.createPublicDatasetAdapters ?? buildDefaultPublicDatasetAdapters;
  const app = new Hono<{ Bindings: AppBindings }>();

  app.use("/api/*", secureHeaders());
  app.use("/api/*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });
  app.use("/api/*", csrfGuard);

  app.get("/api/health", async (c) => {
    try {
      const result = await c.env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
      if (!result || result.ok !== 1) {
        return c.json({ ok: false, db: "error" }, 503);
      }
      return c.json({ ok: true, db: "ok" });
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "health_check_failed",
          message: error instanceof Error ? error.message : "Unknown database error",
        }),
      );
      return c.json({ ok: false, db: "error" }, 503);
    }
  });

  app.get("/api/auth/me", async (c) => {
    const secrets = getConfiguredAuthSecrets(c.env);
    if (!secrets) {
      const unconfigured: AuthStatusResponse = {
        authenticated: false,
        mode: null,
        configured: false,
      };
      return c.json(unconfigured);
    }

    const authenticated = await verifyOwnerSession(c, secrets.sessionSecret);
    const status: AuthStatusResponse = {
      authenticated,
      mode: authenticated ? "owner" : null,
      configured: true,
    };
    return c.json(status);
  });

  app.post("/api/auth/login", jsonBodyLimit, async (c) => {
    const secrets = getConfiguredAuthSecrets(c.env);
    if (!secrets) {
      return c.json({ error: "Server authentication is not configured" }, 503);
    }

    const clientIp = extractClientIp(c.req.raw);
    if (!clientIp) {
      return c.json({ error: "Forbidden" }, 403);
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }

    const parsed = LoginRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid passphrase payload" },
        400,
      );
    }

    const ipHash = await hmacClientIp(clientIp, secrets.sessionSecret);
    const claim = await claimRateLimitSlot(c.env.DB, ipHash);
    if (!claim.allowed) {
      return rateLimitedResponse(c, claim.retryAfterSeconds);
    }

    const isValid = await verifyPassphrase(parsed.data.passphrase, secrets.passphraseHash);
    if (!isValid) {
      if (claim.trippedLockout) {
        return rateLimitedResponse(c, claim.retryAfterSeconds);
      }
      return c.json({ error: "Invalid passphrase" }, 401);
    }

    await releaseRateLimitOnSuccess(c.env.DB, ipHash);
    await issueOwnerSession(c, secrets.sessionSecret);

    const response: LoginSuccessResponse = {
      authenticated: true,
      mode: "owner",
    };
    return c.json(response);
  });

  app.post("/api/auth/logout", jsonBodyLimit, (c) => {
    clearOwnerSession(c);
    return c.json({ ok: true });
  });

  app.get("/api/settings", requireOwner, async (c) => {
    const settings = await getOwnerSettings(c.env.DB);
    return c.json(settings);
  });

  app.put("/api/settings", requireOwner, jsonBodyLimit, async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }

    const parsed = UpdateSettingsRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(extractSettingsFieldErrors(parsed.error), 400);
    }

    const updated = await upsertOwnerSettings(c.env.DB, parsed.data);
    return c.json(updated);
  });

  app.get("/api/diary", requireOwner, async (c) => {
    const url = new URL(c.req.url);
    let requestedDate: string | undefined;
    if (url.searchParams.has("date")) {
      const parsedDate = IsoDateSchema.safeParse(url.searchParams.get("date") ?? "");
      if (!parsedDate.success) {
        return c.json(
          { error: parsedDate.error.issues[0]?.message ?? "Invalid date parameter." },
          400,
        );
      }
      requestedDate = parsedDate.data;
    }

    const snapshot = await getDailyDiary(c.env.DB, requestedDate);
    return c.json(snapshot);
  });

  app.post("/api/meals", requireOwner, mealBodyLimit, async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }

    const parsed = CreateMealRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(extractMealFieldErrors(parsed.error), 400);
    }

    const result = await createMealEntry(c.env.DB, parsed.data);
    if ("invalidSavedFoodId" in result) {
      const message = "Selected Saved Food no longer exists.";
      return c.json({ error: message, fieldErrors: { savedFoodId: message } }, 400);
    }
    if ("conflictDeleted" in result) {
      return c.json({ error: "Meal entry was deleted concurrently during retry." }, 409);
    }

    return c.json(result.meal, result.created ? 201 : 200);
  });

  app.patch("/api/meals/:id", requireOwner, mealBodyLimit, async (c) => {
    const parsedId = MealIdSchema.safeParse(c.req.param("id"));
    if (!parsedId.success) {
      return c.json({ error: parsedId.error.issues[0]?.message ?? "Invalid meal ID." }, 400);
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }

    const parsed = UpdateMealRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(extractMealFieldErrors(parsed.error), 400);
    }

    const updated = await updateMealEntry(c.env.DB, parsedId.data, parsed.data);
    if (!updated) {
      return c.json({ error: "Meal entry not found" }, 404);
    }

    return c.json(updated);
  });

  app.delete("/api/meals/:id", requireOwner, jsonBodyLimit, async (c) => {
    const parsedId = MealIdSchema.safeParse(c.req.param("id"));
    if (!parsedId.success) {
      return c.json({ error: parsedId.error.issues[0]?.message ?? "Invalid meal ID." }, 400);
    }

    const deleted = await deleteMealEntry(c.env.DB, parsedId.data);
    if (!deleted) {
      return c.json({ error: "Meal entry not found" }, 404);
    }

    return c.json({ ok: true, id: parsedId.data });
  });

  app.post("/api/hydration", requireOwner, jsonBodyLimit, async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }

    const parsed = CreateHydrationRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(extractHydrationFieldErrors(parsed.error), 400);
    }

    const result = await createHydrationEntry(c.env.DB, parsed.data);
    if ("conflictDeleted" in result) {
      return c.json({ error: "Hydration entry was deleted concurrently during retry." }, 409);
    }

    return c.json(result.hydration, result.created ? 201 : 200);
  });

  app.patch("/api/hydration/:id", requireOwner, jsonBodyLimit, async (c) => {
    const parsedId = HydrationIdSchema.safeParse(c.req.param("id"));
    if (!parsedId.success) {
      return c.json({ error: parsedId.error.issues[0]?.message ?? "Invalid hydration ID." }, 400);
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }

    const parsed = UpdateHydrationRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(extractHydrationFieldErrors(parsed.error), 400);
    }

    const updated = await updateHydrationEntry(c.env.DB, parsedId.data, parsed.data);
    if (!updated) {
      return c.json({ error: "Hydration entry not found" }, 404);
    }

    return c.json(updated);
  });

  app.delete("/api/hydration/:id", requireOwner, jsonBodyLimit, async (c) => {
    const parsedId = HydrationIdSchema.safeParse(c.req.param("id"));
    if (!parsedId.success) {
      return c.json({ error: parsedId.error.issues[0]?.message ?? "Invalid hydration ID." }, 400);
    }

    const deleted = await deleteHydrationEntry(c.env.DB, parsedId.data);
    if (!deleted) {
      return c.json({ error: "Hydration entry not found" }, 404);
    }

    return c.json({ ok: true, id: parsedId.data });
  });

  app.get("/api/saved-foods", requireOwner, async (c) => {
    const url = new URL(c.req.url);
    let rawQuery: string | undefined;
    if (url.searchParams.has("q")) {
      rawQuery = url.searchParams.get("q") ?? "";
      // Amendment #9: enforce search length cap BEFORE normalization.
      if (rawQuery.length > SAVED_FOOD_SEARCH_MAX) {
        return c.json(
          { error: `Search query must be at most ${SAVED_FOOD_SEARCH_MAX} characters.` },
          400,
        );
      }
    }

    const items = await listSavedFoods(c.env.DB, rawQuery);
    return c.json({ items });
  });

  app.post("/api/saved-foods", requireOwner, jsonBodyLimit, async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }

    const parsed = CreateSavedFoodRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(extractSavedFoodFieldErrors(parsed.error), 400);
    }

    const result = await createSavedFood(c.env.DB, parsed.data);
    if ("conflict" in result) {
      return c.json(
        {
          error: SAVED_FOOD_DUPLICATE_NAME_ERROR,
          fieldErrors: { name: SAVED_FOOD_DUPLICATE_NAME_ERROR },
        },
        409,
      );
    }

    return c.json(result.food, 201);
  });

  app.patch("/api/saved-foods/:id", requireOwner, jsonBodyLimit, async (c) => {
    const parsedId = SavedFoodIdSchema.safeParse(c.req.param("id"));
    if (!parsedId.success) {
      return c.json({ error: parsedId.error.issues[0]?.message ?? "Invalid Saved Food ID." }, 400);
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }

    const parsed = UpdateSavedFoodRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(extractSavedFoodFieldErrors(parsed.error), 400);
    }

    const result = await updateSavedFood(c.env.DB, parsedId.data, parsed.data);
    if ("notFound" in result) {
      return c.json({ error: "Saved Food not found" }, 404);
    }
    if ("conflict" in result) {
      return c.json(
        {
          error: SAVED_FOOD_DUPLICATE_NAME_ERROR,
          fieldErrors: { name: SAVED_FOOD_DUPLICATE_NAME_ERROR },
        },
        409,
      );
    }
    if ("invalidDefaultServing" in result) {
      return c.json(
        {
          error: DEFAULT_SERVING_AMOUNT_REQUIRED_ERROR,
          fieldErrors: { defaultServingAmount: DEFAULT_SERVING_AMOUNT_REQUIRED_ERROR },
        },
        400,
      );
    }

    return c.json(result.food);
  });

  app.delete("/api/saved-foods/:id", requireOwner, jsonBodyLimit, async (c) => {
    const parsedId = SavedFoodIdSchema.safeParse(c.req.param("id"));
    if (!parsedId.success) {
      return c.json({ error: parsedId.error.issues[0]?.message ?? "Invalid Saved Food ID." }, 400);
    }

    const deleted = await deleteSavedFood(c.env.DB, parsedId.data);
    if (!deleted) {
      return c.json({ error: "Saved Food not found" }, 404);
    }

    return c.json({ ok: true, id: parsedId.data });
  });

  app.get("/api/public-foods/search", requireOwner, async (c) => {
    const url = new URL(c.req.url);
    const rawQuery = url.searchParams.get("q") ?? "";
    if (rawQuery.length > PUBLIC_DATASET_QUERY_MAX) {
      return c.json(
        { error: `Search query must be at most ${PUBLIC_DATASET_QUERY_MAX} characters.` },
        400,
      );
    }

    let limit = PUBLIC_DATASET_LIMIT_DEFAULT;
    if (url.searchParams.has("limit")) {
      const rawLimit = (url.searchParams.get("limit") ?? "").trim();
      if (!/^\d+$/.test(rawLimit)) {
        return c.json({ error: "Limit must be a whole number." }, 400);
      }
      limit = Number.parseInt(rawLimit, 10);
    }

    let providerFilter: "all" | "open_food_facts" | "usda_fdc" = "all";
    if (url.searchParams.has("provider")) {
      const parsedProvider = PublicDatasetProviderFilterSchema.safeParse(
        url.searchParams.get("provider") ?? "",
      );
      if (!parsedProvider.success) {
        return c.json({ error: "Provider must be all, open_food_facts, or usda_fdc." }, 400);
      }
      providerFilter = parsedProvider.data;
    }

    const parsed = PublicDatasetSearchRequestSchema.safeParse({
      q: rawQuery,
      limit,
      provider: providerFilter,
    });
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid public food search query." },
        400,
      );
    }

    // Fail-closed opt-in gate BEFORE building adapters or issuing any outbound fetch().
    const settings = await getOwnerSettings(c.env.DB);
    if (!settings.enablePublicDatasets) {
      return c.json(
        {
          error: PUBLIC_DATASETS_DISABLED_MESSAGE,
          code: "public_datasets_disabled",
        },
        403,
      );
    }

    const startedAt = Date.now();
    try {
      const adapters = buildPublicDatasetAdapters(c.env);
      const response = await executePublicDatasetSearch({
        query: parsed.data.q,
        limit: parsed.data.limit ?? PUBLIC_DATASET_LIMIT_DEFAULT,
        providerFilter: parsed.data.provider ?? "all",
        adapters,
        signal: c.req.raw.signal,
      });
      return c.json(response);
    } catch (error) {
      if (error instanceof PublicDatasetAdapterError) {
        const statusCode = mapPublicDatasetErrorStatus(error);
        console.error(
          JSON.stringify({
            event: "public_food_search_failed",
            provider: error.provider,
            code: error.code,
            statusCode,
            latencyMs: Date.now() - startedAt,
          }),
        );
        if (statusCode === 429 && error.retryAfterSeconds !== undefined) {
          c.header("Retry-After", String(error.retryAfterSeconds));
          return c.json(
            {
              error: error.message,
              code: error.code,
              retryAfterSeconds: error.retryAfterSeconds,
            },
            429,
          );
        }
        return c.json({ error: error.message, code: error.code }, statusCode);
      }
      if (c.req.raw.signal.aborted) {
        // 499 (Client Closed Request) is outside Hono's StatusCode union; avoid casts.
        return new Response(null, { status: 499 });
      }
      throw error;
    }
  });

  app.post("/api/estimate", requireOwner, mealBodyLimit, async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }

    const parsed = EstimateMealRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid estimation payload." },
        400,
      );
    }

    const startedAt = Date.now();
    const { text, mode } = parsed.data;
    const manualProvider = new ManualFallbackProvider();

    const lazyGeminiProvider: EstimationProvider = {
      id: GEMINI_PROVIDER_ID,
      async estimate(request, context) {
        const geminiConfig = getConfiguredGeminiConfig(c.env);
        if (!geminiConfig) {
          throw new EstimationProviderError(
            "missing_api_key",
            "AI estimation is not configured on this server.",
          );
        }
        const candidates =
          request.mode === "hybrid"
            ? await listTopSavedFoods(c.env.DB, ESTIMATION_MAX_CANDIDATES)
            : [];
        const provider = new GeminiEstimationProvider({
          client: buildGeminiClient(geminiConfig.apiKey),
          model: geminiConfig.model,
        });
        return provider.estimate({ ...request, savedFoods: candidates }, context);
      },
    };

    const hybridProvider = new HybridEstimationProvider({
      manualProvider,
      fallbackProvider: lazyGeminiProvider,
      lookupExactSavedFood: (normalizedName) =>
        findSavedFoodByNormalizedName(c.env.DB, normalizedName),
    });

    const registry = createEstimationProviderRegistry([
      manualProvider,
      lazyGeminiProvider,
      hybridProvider,
    ]);
    const activeProvider =
      registry.get(mode === "manual" ? MANUAL_PROVIDER_ID : HYBRID_PROVIDER_ID) ?? manualProvider;

    try {
      const result = await activeProvider.estimate(
        {
          text,
          mode,
          savedFoods: [],
        },
        { signal: c.req.raw.signal },
      );
      return c.json(result);
    } catch (error) {
      if (error instanceof SavedFoodScaleOverflowError) {
        return c.json({ error: error.message }, 400);
      }
      if (error instanceof EstimationProviderError) {
        const statusCode = mapEstimationErrorStatus(error);
        console.error(
          JSON.stringify({
            event: "estimate_failed",
            mode,
            code: error.code,
            statusCode,
            latencyMs: Date.now() - startedAt,
          }),
        );
        if (statusCode === 429 && error.retryAfterSeconds !== undefined) {
          c.header("Retry-After", String(error.retryAfterSeconds));
          return c.json(
            {
              error: error.message,
              code: error.code,
              retryAfterSeconds: error.retryAfterSeconds,
            },
            429,
          );
        }
        return c.json({ error: error.message, code: error.code }, statusCode);
      }
      throw error;
    }
  });

  app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

  app.onError((error, c) => {
    console.error(
      JSON.stringify({
        event: "worker_unhandled_error",
        path: new URL(c.req.url).pathname,
        message: error instanceof Error ? error.message : "Unknown error",
      }),
    );
    return c.json({ error: "Internal server error" }, 500);
  });

  return app;
}

const app = createApp();

export default {
  fetch(request: Request, env: AppBindings, ctx: ExecutionContext): Promise<Response> | Response {
    return app.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<AppBindings>;
