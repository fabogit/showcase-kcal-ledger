import {
  CreateMealRequestSchema,
  IsoDateSchema,
  MealIdSchema,
  UpdateMealRequestSchema,
  compareMealEntries,
  extractMealFieldErrors,
  normalizeCreateMealPayload,
  normalizeUpdateMealPayload,
  type CreateMealRequest,
  type DailySnapshot,
  type MealEntry,
  type UpdateMealRequest,
} from "../../shared/diary.ts";
import {
  ESTIMATION_MAX_CANDIDATES,
  EstimateMealRequestSchema,
  EstimationProviderError,
  type EstimationProvider,
  type EstimateMealRequest,
  type EstimationResponse,
} from "../../shared/estimation.ts";
import {
  HybridEstimationProvider,
  ManualFallbackProvider,
  SavedFoodScaleOverflowError,
  mapEstimationErrorStatus,
} from "../../shared/estimationProviders.ts";
import {
  CreateHydrationRequestSchema,
  HydrationIdSchema,
  UpdateHydrationRequestSchema,
  compareHydrationEntries,
  extractHydrationFieldErrors,
  normalizeCreateHydrationPayload,
  normalizeUpdateHydrationPayload,
  type CreateHydrationRequest,
  type HydrationEntry,
  type UpdateHydrationRequest,
} from "../../shared/hydration.ts";
import { computeDailySummary, getLocalDateString } from "../../shared/nutrition.ts";
import { canonicalizeIsoDateTime } from "../../shared/primitives.ts";
import {
  PUBLIC_DATASETS_DISABLED_MESSAGE,
  PUBLIC_DATASET_LIMIT_DEFAULT,
  PublicDatasetSearchRequestSchema,
  type PublicDatasetProviderId,
  type PublicDatasetSearchRequest,
  type PublicDatasetSearchResponse,
} from "../../shared/publicFoods.ts";
import {
  CreateSavedFoodRequestSchema,
  DEFAULT_SERVING_AMOUNT_REQUIRED_ERROR,
  SAVED_FOOD_DUPLICATE_NAME_ERROR,
  SAVED_FOOD_SEARCH_MAX,
  SavedFoodIdSchema,
  UpdateSavedFoodRequestSchema,
  extractSavedFoodFieldErrors,
  normalizeCreateSavedFoodPayload,
  normalizeSavedFoodName,
  normalizeUpdateSavedFoodPayload,
  type CreateSavedFoodRequest,
  type SavedFood,
  type SavedFoodListItem,
  type UpdateSavedFoodRequest,
} from "../../shared/savedFoods.ts";
import {
  UpdateSettingsRequestSchema,
  extractSettingsFieldErrors,
  normalizeSettingsPayload,
  type UpdateSettingsRequest,
  type UserSettings,
} from "../../shared/settings.ts";
import { ApiError } from "./apiError.ts";
import { DEMO_PUBLIC_FOOD_CATALOG, createDemoSeedState } from "./demoFixtures.ts";
import type { DataRepository } from "./repository.ts";

const MISSING_DEMO_AI_KEY_MESSAGE =
  "Live AI estimation in Demo Sandbox requires your own temporary Gemini API key. Add one in Settings (stored in sessionStorage only), use Saved Foods in Hybrid mode, or add your meal manually below.";

const MISSING_SAVED_FOOD_FK_MESSAGE = "Selected Saved Food no longer exists.";

export interface DemoRepositoryOptions {
  readonly estimationProvider?: EstimationProvider;
  readonly now?: () => Date;
  readonly idGenerator?: () => string;
}

function cloneSettings(settings: UserSettings): UserSettings {
  return { ...settings };
}

function cloneMeal(meal: MealEntry): MealEntry {
  return { ...meal };
}

function cloneHydration(entry: HydrationEntry): HydrationEntry {
  return { ...entry };
}

function cloneSavedFood(food: SavedFood): SavedFood {
  return { ...food };
}

function createAbortError(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) {
    return signal.reason;
  }
  return new DOMException("The operation was aborted.", "AbortError");
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  return (
    ((error instanceof DOMException || error instanceof Error) && error.name === "AbortError") ||
    (signal?.aborted === true && error === signal.reason)
  );
}

function compareSavedFoodListItems(a: SavedFoodListItem, b: SavedFoodListItem): number {
  if (a.usageCount !== b.usageCount) {
    return b.usageCount - a.usageCount;
  }
  const aNull = a.lastUsedAt === null;
  const bNull = b.lastUsedAt === null;
  if (aNull !== bNull) {
    return aNull ? 1 : -1;
  }
  if (a.lastUsedAt !== null && b.lastUsedAt !== null && a.lastUsedAt !== b.lastUsedAt) {
    return a.lastUsedAt < b.lastUsedAt ? 1 : -1;
  }
  if (a.updatedAt !== b.updatedAt) {
    return a.updatedAt < b.updatedAt ? 1 : -1;
  }
  if (a.normalizedName !== b.normalizedName) {
    return a.normalizedName < b.normalizedName ? -1 : 1;
  }
  if (a.id !== b.id) {
    return a.id < b.id ? -1 : 1;
  }
  return 0;
}

/**
 * Interactive 100% client-side in-RAM DataRepository implementing strict contract
 * and validation parity with ApiRepository and the Cloudflare Worker API.
 * Zero network calls, zero localStorage/sessionStorage access.
 */
export class DemoRepository implements DataRepository {
  readonly mode = "demo" as const;

  private settings: UserSettings;
  private readonly meals = new Map<string, MealEntry>();
  private readonly hydration = new Map<string, HydrationEntry>();
  private readonly savedFoods = new Map<string, SavedFood>();
  private readonly estimationProvider?: EstimationProvider;
  private readonly now: () => Date;
  private readonly idGenerator: () => string;

  constructor(options: DemoRepositoryOptions = {}) {
    this.estimationProvider = options.estimationProvider;
    this.now = options.now ?? (() => new Date());
    this.idGenerator = options.idGenerator ?? (() => crypto.randomUUID());

    const seed = createDemoSeedState(this.now());
    this.settings = cloneSettings(seed.settings);
    for (const food of seed.savedFoods) {
      this.savedFoods.set(food.id, cloneSavedFood(food));
    }
    for (const meal of seed.meals) {
      this.meals.set(meal.id, cloneMeal(meal));
    }
    for (const entry of seed.hydration) {
      this.hydration.set(entry.id, cloneHydration(entry));
    }
  }

  private nowIso(): string {
    return canonicalizeIsoDateTime(this.now().toISOString());
  }

  private buildSavedFoodList(normalizedQuery: string): SavedFoodListItem[] {
    const usage = new Map<string, { count: number; lastUsedAt: string | null }>();
    for (const meal of this.meals.values()) {
      if (meal.savedFoodId === null) {
        continue;
      }
      const existing = usage.get(meal.savedFoodId);
      if (!existing) {
        usage.set(meal.savedFoodId, { count: 1, lastUsedAt: meal.loggedAt });
      } else {
        existing.count += 1;
        if (existing.lastUsedAt === null || meal.loggedAt > existing.lastUsedAt) {
          existing.lastUsedAt = meal.loggedAt;
        }
      }
    }

    const items: SavedFoodListItem[] = [];
    for (const food of this.savedFoods.values()) {
      if (normalizedQuery.length > 0 && !food.normalizedName.includes(normalizedQuery)) {
        continue;
      }
      const stats = usage.get(food.id);
      items.push({
        ...cloneSavedFood(food),
        usageCount: stats?.count ?? 0,
        lastUsedAt: stats?.lastUsedAt ?? null,
      });
    }

    items.sort(compareSavedFoodListItems);
    return items;
  }

  async getSettings(): Promise<UserSettings> {
    return cloneSettings(this.settings);
  }

  async updateSettings(input: UpdateSettingsRequest): Promise<UserSettings> {
    const parsed = UpdateSettingsRequestSchema.safeParse(input);
    if (!parsed.success) {
      const formatted = extractSettingsFieldErrors(parsed.error);
      throw new ApiError(formatted.error, 400, undefined, formatted.fieldErrors);
    }

    const normalized = normalizeSettingsPayload(parsed.data);
    this.settings = {
      ...normalized,
      updatedAt: this.nowIso(),
    };
    return cloneSettings(this.settings);
  }

  async getDailySnapshot(date?: string): Promise<DailySnapshot> {
    let entryDate: string;
    if (date !== undefined) {
      const parsedDate = IsoDateSchema.safeParse(date);
      if (!parsedDate.success) {
        throw new ApiError(parsedDate.error.issues[0]?.message ?? "Invalid date parameter.", 400);
      }
      entryDate = parsedDate.data;
    } else {
      entryDate = getLocalDateString(this.now(), this.settings.timezone);
    }

    const meals = Array.from(this.meals.values())
      .filter((meal) => meal.entryDate === entryDate)
      .sort(compareMealEntries)
      .map(cloneMeal);

    const hydration = Array.from(this.hydration.values())
      .filter((entry) => entry.entryDate === entryDate)
      .sort(compareHydrationEntries)
      .map(cloneHydration);

    const settings = cloneSettings(this.settings);
    const summary = computeDailySummary(entryDate, meals, hydration, settings);

    return {
      date: entryDate,
      meals,
      hydration,
      settings,
      summary,
    };
  }

  async createMeal(input: CreateMealRequest): Promise<MealEntry> {
    const parsed = CreateMealRequestSchema.safeParse(input);
    if (!parsed.success) {
      const formatted = extractMealFieldErrors(parsed.error);
      throw new ApiError(formatted.error, 400, undefined, formatted.fieldErrors);
    }

    const normalized = normalizeCreateMealPayload(parsed.data);

    // Match worker/diary.ts: idempotency replay takes precedence over FK check
    // so retrying a previously committed meal still succeeds after its Saved Food is deleted.
    for (const existing of this.meals.values()) {
      if (existing.clientRequestId === normalized.clientRequestId) {
        return cloneMeal(existing);
      }
    }

    if (normalized.savedFoodId !== null && !this.savedFoods.has(normalized.savedFoodId)) {
      throw new ApiError(MISSING_SAVED_FOOD_FK_MESSAGE, 400, undefined, {
        savedFoodId: MISSING_SAVED_FOOD_FK_MESSAGE,
      });
    }

    const nowIso = this.nowIso();
    const meal: MealEntry = {
      id: this.idGenerator(),
      clientRequestId: normalized.clientRequestId,
      entryDate: normalized.entryDate,
      loggedAt: normalized.loggedAt ?? nowIso,
      mealSlot: normalized.mealSlot,
      name: normalized.name,
      kcal: normalized.kcal,
      proteinG: normalized.proteinG,
      carbsG: normalized.carbsG,
      fatG: normalized.fatG,
      source: normalized.source,
      assumption: normalized.assumption,
      rawInput: normalized.rawInput,
      createdAt: nowIso,
      updatedAt: nowIso,
      savedFoodId: normalized.savedFoodId,
      loggedAmount: normalized.loggedAmount,
      loggedUnit: normalized.loggedUnit,
    };

    this.meals.set(meal.id, meal);
    return cloneMeal(meal);
  }

  async updateMeal(id: string, input: UpdateMealRequest): Promise<MealEntry> {
    const parsedId = MealIdSchema.safeParse(id);
    if (!parsedId.success) {
      throw new ApiError(parsedId.error.issues[0]?.message ?? "Invalid meal ID.", 400);
    }

    const parsed = UpdateMealRequestSchema.safeParse(input);
    if (!parsed.success) {
      const formatted = extractMealFieldErrors(parsed.error);
      throw new ApiError(formatted.error, 400, undefined, formatted.fieldErrors);
    }

    const existing = this.meals.get(parsedId.data);
    if (!existing) {
      throw new ApiError("Meal entry not found", 404);
    }

    const normalized = normalizeUpdateMealPayload(parsed.data);
    const updated: MealEntry = {
      ...existing,
      updatedAt: this.nowIso(),
    };

    if (normalized.entryDate !== undefined) updated.entryDate = normalized.entryDate;
    if (normalized.loggedAt !== undefined) updated.loggedAt = normalized.loggedAt;
    if (normalized.mealSlot !== undefined) updated.mealSlot = normalized.mealSlot;
    if (normalized.name !== undefined) updated.name = normalized.name;
    if (normalized.kcal !== undefined) updated.kcal = normalized.kcal;
    if (normalized.proteinG !== undefined) updated.proteinG = normalized.proteinG;
    if (normalized.carbsG !== undefined) updated.carbsG = normalized.carbsG;
    if (normalized.fatG !== undefined) updated.fatG = normalized.fatG;
    if (normalized.assumption !== undefined) updated.assumption = normalized.assumption;
    if (normalized.loggedAmount !== undefined) updated.loggedAmount = normalized.loggedAmount;
    if (normalized.loggedUnit !== undefined) updated.loggedUnit = normalized.loggedUnit;

    this.meals.set(updated.id, updated);
    return cloneMeal(updated);
  }

  async deleteMeal(id: string): Promise<void> {
    const parsedId = MealIdSchema.safeParse(id);
    if (!parsedId.success) {
      throw new ApiError(parsedId.error.issues[0]?.message ?? "Invalid meal ID.", 400);
    }
    if (!this.meals.delete(parsedId.data)) {
      throw new ApiError("Meal entry not found", 404);
    }
  }

  async createHydration(input: CreateHydrationRequest): Promise<HydrationEntry> {
    const parsed = CreateHydrationRequestSchema.safeParse(input);
    if (!parsed.success) {
      const formatted = extractHydrationFieldErrors(parsed.error);
      throw new ApiError(formatted.error, 400, undefined, formatted.fieldErrors);
    }

    const normalized = normalizeCreateHydrationPayload(parsed.data);

    for (const existing of this.hydration.values()) {
      if (existing.clientRequestId === normalized.clientRequestId) {
        return cloneHydration(existing);
      }
    }

    const nowIso = this.nowIso();
    const entry: HydrationEntry = {
      id: this.idGenerator(),
      clientRequestId: normalized.clientRequestId,
      entryDate: normalized.entryDate,
      loggedAt: normalized.loggedAt ?? nowIso,
      amountMl: normalized.amountMl,
      source: normalized.source,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.hydration.set(entry.id, entry);
    return cloneHydration(entry);
  }

  async updateHydration(id: string, input: UpdateHydrationRequest): Promise<HydrationEntry> {
    const parsedId = HydrationIdSchema.safeParse(id);
    if (!parsedId.success) {
      throw new ApiError(parsedId.error.issues[0]?.message ?? "Invalid hydration ID.", 400);
    }

    const parsed = UpdateHydrationRequestSchema.safeParse(input);
    if (!parsed.success) {
      const formatted = extractHydrationFieldErrors(parsed.error);
      throw new ApiError(formatted.error, 400, undefined, formatted.fieldErrors);
    }

    const existing = this.hydration.get(parsedId.data);
    if (!existing) {
      throw new ApiError("Hydration entry not found", 404);
    }

    const normalized = normalizeUpdateHydrationPayload(parsed.data);
    const updated: HydrationEntry = {
      ...existing,
      updatedAt: this.nowIso(),
    };

    if (normalized.amountMl !== undefined) updated.amountMl = normalized.amountMl;
    if (normalized.entryDate !== undefined) updated.entryDate = normalized.entryDate;
    if (normalized.loggedAt !== undefined) updated.loggedAt = normalized.loggedAt;

    this.hydration.set(updated.id, updated);
    return cloneHydration(updated);
  }

  async deleteHydration(id: string): Promise<void> {
    const parsedId = HydrationIdSchema.safeParse(id);
    if (!parsedId.success) {
      throw new ApiError(parsedId.error.issues[0]?.message ?? "Invalid hydration ID.", 400);
    }
    if (!this.hydration.delete(parsedId.data)) {
      throw new ApiError("Hydration entry not found", 404);
    }
  }

  async getSavedFoods(query?: string): Promise<SavedFoodListItem[]> {
    let normalizedQuery = "";
    if (query !== undefined) {
      // Enforce length cap BEFORE NFKD normalization (matches worker/index.ts Amendment #9).
      if (query.length > SAVED_FOOD_SEARCH_MAX) {
        throw new ApiError(
          `Search query must be at most ${SAVED_FOOD_SEARCH_MAX} characters.`,
          400,
        );
      }
      normalizedQuery = normalizeSavedFoodName(query);
    }

    return this.buildSavedFoodList(normalizedQuery);
  }

  async createSavedFood(input: CreateSavedFoodRequest): Promise<SavedFood> {
    const parsed = CreateSavedFoodRequestSchema.safeParse(input);
    if (!parsed.success) {
      const formatted = extractSavedFoodFieldErrors(parsed.error);
      throw new ApiError(formatted.error, 400, undefined, formatted.fieldErrors);
    }

    const normalized = normalizeCreateSavedFoodPayload(parsed.data);
    const normalizedName = normalizeSavedFoodName(normalized.name);

    for (const existing of this.savedFoods.values()) {
      if (existing.normalizedName === normalizedName) {
        throw new ApiError(SAVED_FOOD_DUPLICATE_NAME_ERROR, 409, undefined, {
          name: SAVED_FOOD_DUPLICATE_NAME_ERROR,
        });
      }
    }

    const nowIso = this.nowIso();
    const food: SavedFood = {
      id: this.idGenerator(),
      name: normalized.name,
      normalizedName,
      referenceAmount: normalized.referenceAmount,
      referenceUnit: normalized.referenceUnit,
      defaultServingAmount: normalized.defaultServingAmount,
      defaultServingLabel: normalized.defaultServingLabel,
      kcal: normalized.kcal,
      proteinG: normalized.proteinG,
      carbsG: normalized.carbsG,
      fatG: normalized.fatG,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.savedFoods.set(food.id, food);
    return cloneSavedFood(food);
  }

  async updateSavedFood(id: string, input: UpdateSavedFoodRequest): Promise<SavedFood> {
    const parsedId = SavedFoodIdSchema.safeParse(id);
    if (!parsedId.success) {
      throw new ApiError(parsedId.error.issues[0]?.message ?? "Invalid Saved Food ID.", 400);
    }

    const parsed = UpdateSavedFoodRequestSchema.safeParse(input);
    if (!parsed.success) {
      const formatted = extractSavedFoodFieldErrors(parsed.error);
      throw new ApiError(formatted.error, 400, undefined, formatted.fieldErrors);
    }

    const existing = this.savedFoods.get(parsedId.data);
    if (!existing) {
      throw new ApiError("Saved Food not found", 404);
    }

    const normalized = normalizeUpdateSavedFoodPayload(parsed.data);
    const nextNormalizedName =
      normalized.name !== undefined
        ? normalizeSavedFoodName(normalized.name)
        : existing.normalizedName;

    if (normalized.name !== undefined) {
      for (const other of this.savedFoods.values()) {
        if (other.id !== existing.id && other.normalizedName === nextNormalizedName) {
          throw new ApiError(SAVED_FOOD_DUPLICATE_NAME_ERROR, 409, undefined, {
            name: SAVED_FOOD_DUPLICATE_NAME_ERROR,
          });
        }
      }
    }

    const nextUnit =
      normalized.referenceUnit !== undefined ? normalized.referenceUnit : existing.referenceUnit;
    const nextServingAmount =
      normalized.defaultServingAmount !== undefined
        ? normalized.defaultServingAmount
        : existing.defaultServingAmount;
    const nextServingLabel =
      normalized.defaultServingLabel !== undefined
        ? normalized.defaultServingLabel
        : existing.defaultServingLabel;

    if (nextUnit !== "serving" && nextServingLabel !== null && nextServingAmount === null) {
      throw new ApiError(DEFAULT_SERVING_AMOUNT_REQUIRED_ERROR, 400, undefined, {
        defaultServingAmount: DEFAULT_SERVING_AMOUNT_REQUIRED_ERROR,
      });
    }

    const updated: SavedFood = {
      ...existing,
      name: normalized.name ?? existing.name,
      normalizedName: nextNormalizedName,
      referenceAmount: normalized.referenceAmount ?? existing.referenceAmount,
      referenceUnit: nextUnit,
      defaultServingAmount: nextServingAmount,
      defaultServingLabel: nextServingLabel,
      kcal: normalized.kcal ?? existing.kcal,
      proteinG: normalized.proteinG ?? existing.proteinG,
      carbsG: normalized.carbsG ?? existing.carbsG,
      fatG: normalized.fatG ?? existing.fatG,
      updatedAt: this.nowIso(),
    };

    this.savedFoods.set(updated.id, updated);
    return cloneSavedFood(updated);
  }

  async deleteSavedFood(id: string): Promise<void> {
    const parsedId = SavedFoodIdSchema.safeParse(id);
    if (!parsedId.success) {
      throw new ApiError(parsedId.error.issues[0]?.message ?? "Invalid Saved Food ID.", 400);
    }

    if (!this.savedFoods.delete(parsedId.data)) {
      throw new ApiError("Saved Food not found", 404);
    }

    // SQLite ON DELETE SET NULL parity: unlink meals without mutating updatedAt or snapshots.
    for (const meal of this.meals.values()) {
      if (meal.savedFoodId === parsedId.data) {
        meal.savedFoodId = null;
      }
    }
  }

  async estimateMeal(
    input: EstimateMealRequest,
    signal?: AbortSignal,
  ): Promise<EstimationResponse> {
    if (signal?.aborted) {
      throw createAbortError(signal);
    }

    const parsed = EstimateMealRequestSchema.safeParse(input);
    if (!parsed.success) {
      throw new ApiError(parsed.error.issues[0]?.message ?? "Invalid estimation payload.", 400);
    }

    const manualProvider = new ManualFallbackProvider();
    const innerFallback: EstimationProvider = this.estimationProvider ?? {
      id: "demo_unconfigured",
      async estimate() {
        throw new EstimationProviderError("missing_api_key", MISSING_DEMO_AI_KEY_MESSAGE);
      },
    };
    const lazyFallbackProvider: EstimationProvider = {
      id: innerFallback.id,
      estimate: async (request, context) => {
        const candidates =
          request.mode === "hybrid"
            ? this.buildSavedFoodList("").slice(0, ESTIMATION_MAX_CANDIDATES)
            : [];
        return innerFallback.estimate({ ...request, savedFoods: candidates }, context);
      },
    };

    const hybridProvider = new HybridEstimationProvider({
      manualProvider,
      fallbackProvider: lazyFallbackProvider,
      lookupExactSavedFood: async (normalizedName) => {
        for (const food of this.savedFoods.values()) {
          if (food.normalizedName === normalizedName) {
            return cloneSavedFood(food);
          }
        }
        return null;
      },
    });

    try {
      return await hybridProvider.estimate(
        {
          text: parsed.data.text,
          mode: parsed.data.mode,
          savedFoods: [],
        },
        signal ? { signal } : undefined,
      );
    } catch (error: unknown) {
      if (isAbortError(error, signal)) {
        throw error;
      }
      if (error instanceof SavedFoodScaleOverflowError) {
        throw new ApiError(error.message, 400);
      }
      if (error instanceof EstimationProviderError) {
        const statusCode = mapEstimationErrorStatus(error);
        throw new ApiError(
          error.message,
          statusCode,
          statusCode === 429 ? error.retryAfterSeconds : undefined,
          undefined,
          error.code,
        );
      }
      throw error;
    }
  }

  async searchPublicFoods(
    input: PublicDatasetSearchRequest,
    signal?: AbortSignal,
  ): Promise<PublicDatasetSearchResponse> {
    if (signal?.aborted) {
      throw createAbortError(signal);
    }

    const parsed = PublicDatasetSearchRequestSchema.safeParse(input);
    if (!parsed.success) {
      throw new ApiError(
        parsed.error.issues[0]?.message ?? "Invalid public food search query.",
        400,
      );
    }

    if (!this.settings.enablePublicDatasets) {
      throw new ApiError(
        PUBLIC_DATASETS_DISABLED_MESSAGE,
        403,
        undefined,
        undefined,
        "public_datasets_disabled",
      );
    }

    const normalizedQuery = normalizeSavedFoodName(parsed.data.q);
    const limit = parsed.data.limit ?? PUBLIC_DATASET_LIMIT_DEFAULT;
    const providerFilter = parsed.data.provider ?? "all";
    const sourcesQueried: PublicDatasetProviderId[] =
      providerFilter === "all" ? ["open_food_facts", "usda_fdc"] : [providerFilter];

    const matched = DEMO_PUBLIC_FOOD_CATALOG.filter((candidate) => {
      if (providerFilter !== "all" && candidate.provider !== providerFilter) {
        return false;
      }
      if (candidate.externalId === parsed.data.q) {
        return true;
      }
      const haystack = normalizeSavedFoodName(
        candidate.brand ? `${candidate.name} ${candidate.brand}` : candidate.name,
      );
      return haystack.includes(normalizedQuery);
    })
      .slice(0, limit)
      .map((candidate) => ({
        ...candidate,
        macroConsistency: { ...candidate.macroConsistency },
      }));

    return {
      query: parsed.data.q,
      items: matched,
      sourcesQueried,
      warnings: [],
    };
  }
}
