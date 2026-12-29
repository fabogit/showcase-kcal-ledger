import { useEffect, useMemo, useRef, useState } from "react";
import {
  CreateMealRequestSchema,
  MEAL_ASSUMPTION_MAX,
  MEAL_FIELDS,
  MEAL_NAME_MAX,
  MEAL_RAW_INPUT_MAX,
  UpdateMealRequestSchema,
  compareMealEntries,
  extractMealFieldErrors,
  normalizeCreateMealPayload,
  normalizeUpdateMealPayload,
  type DailySnapshot,
  type MealEntry,
  type MealField,
  type MealFieldErrors,
  type MealSlot,
  type MealSource,
} from "../../shared/diary.ts";
import {
  CreateHydrationRequestSchema,
  compareHydrationEntries,
  normalizeCreateHydrationPayload,
  type HydrationEntry,
} from "../../shared/hydration.ts";
import type { EstimationMode } from "../../shared/settings.ts";
import {
  checkMacroCalorieConsistency,
  computeDailySummary,
  formatLocalTime,
  getDefaultMealSlotForTime,
  getLocalDateString,
  isValidIsoDate,
  roundMacroG,
  shiftIsoDate,
  type ScaledNutritionResult,
} from "../../shared/nutrition.ts";
import {
  PUBLIC_DATASET_PROVIDER_ID,
  buildPublicFoodProvenance,
  type PublicFoodCandidate,
} from "../../shared/publicFoods.ts";
import {
  SAVED_FOOD_FIELDS,
  type SavedFoodField,
  type SavedFoodFieldErrors,
} from "../../shared/savedFoods.ts";
import { ApiError } from "../data/apiError.ts";
import type { DataRepository } from "../data/repository.ts";
import {
  EstimationPreview,
  type DraftHydrationItem,
  type DraftMealItem,
  type EstimationPreviewState,
} from "./EstimationPreview.tsx";
import {
  HydrationCard,
  type FailedQuickAddState,
  type PendingQuickAddState,
} from "./HydrationCard.tsx";
import { parseStrictInteger } from "./numberParsing.ts";
import {
  MealForm,
  createEmptyMealForm,
  mealToFormValues,
  parseMealNumbers,
  type MealFormValues,
} from "./MealForm.tsx";
import {
  SavedFoodForm,
  mealToSavedFoodFormValues,
  parseSavedFoodFormValues,
  type SavedFoodFormValues,
} from "./SavedFoodForm.tsx";
import { PublicFoodScaler } from "./PublicFoodScaler.tsx";
import { PublicFoodSearchPanel } from "./PublicFoodSearchPanel.tsx";

export interface DiaryViewProps {
  repository: DataRepository;
  onUnauthorized?: () => void;
  initialDate?: string;
  onConsumeInitialDate?: () => void;
  onOpenSettings?: () => void;
}

type MealSlotGroupKey = MealSlot | "uncategorized";

const SLOT_ORDER: readonly MealSlotGroupKey[] = [
  "breakfast",
  "lunch",
  "dinner",
  "snack",
  "uncategorized",
];

const SLOT_LABELS: Record<MealSlotGroupKey, string> = {
  breakfast: "Breakfast",
  lunch: "Lunch",
  dinner: "Dinner",
  snack: "Snack",
  uncategorized: "Uncategorized",
};

const NON_MANUAL_SOURCE_LABELS: Partial<Record<MealSource, string>> = {
  estimated: "Estimated",
  saved_food: "Saved Food",
};

const MEAL_FIELD_SET: ReadonlySet<string> = new Set<string>(MEAL_FIELDS);
const SAVED_FOOD_FIELD_SET: ReadonlySet<string> = new Set<string>(SAVED_FOOD_FIELDS);

function mapServerSavedFoodFieldErrors(error: ApiError): SavedFoodFieldErrors {
  const mapped: SavedFoodFieldErrors = {};
  if (!error.fieldErrors) {
    return mapped;
  }
  for (const [key, message] of Object.entries(error.fieldErrors)) {
    if (SAVED_FOOD_FIELD_SET.has(key) && message) {
      mapped[key as SavedFoodField] = message;
    }
  }
  return mapped;
}

function mapServerMealFieldErrors(error: ApiError): MealFieldErrors {
  const mapped: MealFieldErrors = {};
  if (!error.fieldErrors) {
    return mapped;
  }
  for (const [key, message] of Object.entries(error.fieldErrors)) {
    if (MEAL_FIELD_SET.has(key) && message) {
      mapped[key as MealField] = message;
    }
  }
  return mapped;
}

function rebuildSnapshotWithMeals(snapshot: DailySnapshot, nextMeals: MealEntry[]): DailySnapshot {
  const sortedMeals = [...nextMeals].sort(compareMealEntries);
  return {
    ...snapshot,
    meals: sortedMeals,
    summary: computeDailySummary(snapshot.date, sortedMeals, snapshot.hydration, snapshot.settings),
  };
}

function upsertMealInList(meals: MealEntry[], nextMeal: MealEntry): MealEntry[] {
  const exists = meals.some((entry) => entry.id === nextMeal.id);
  return exists
    ? meals.map((entry) => (entry.id === nextMeal.id ? nextMeal : entry))
    : [...meals, nextMeal];
}

function rebuildSnapshotWithHydration(
  snapshot: DailySnapshot,
  nextHydration: HydrationEntry[],
): DailySnapshot {
  const sortedHydration = [...nextHydration].sort(compareHydrationEntries);
  return {
    ...snapshot,
    hydration: sortedHydration,
    summary: computeDailySummary(snapshot.date, snapshot.meals, sortedHydration, snapshot.settings),
  };
}

function upsertHydrationInList(
  entries: HydrationEntry[],
  nextEntry: HydrationEntry,
): HydrationEntry[] {
  const exists = entries.some((entry) => entry.id === nextEntry.id);
  return exists
    ? entries.map((entry) => (entry.id === nextEntry.id ? nextEntry : entry))
    : [...entries, nextEntry];
}

interface MacroProgressTileProps {
  label: string;
  value: number;
  target: number;
}

function MacroProgressTile({ label, value, target }: MacroProgressTileProps) {
  const isOver = target > 0 && value > target;
  const max = target > 0 ? target : 100;
  const progressValue = target > 0 ? Math.min(value, target) : 0;
  const percent = target > 0 ? Math.round((value / target) * 100) : 0;
  return (
    <div className="m3-card-tonal stack-xs">
      <span className="muted-text">{label}</span>
      <strong className="diary-tabular">
        {value} / {target} g
      </strong>
      <progress
        className={`m3-progress m3-progress-sm${isOver ? " m3-progress-over" : ""}`}
        aria-label={`${label} progress`}
        aria-valuetext={`${value} of ${target} g (${percent}%)`}
        value={progressValue}
        max={max}
      />
    </div>
  );
}

export function DiaryView({
  repository,
  onUnauthorized,
  initialDate,
  onConsumeInitialDate,
  onOpenSettings,
}: DiaryViewProps) {
  const [selectedDate, setSelectedDate] = useState<string | undefined>(initialDate);
  const [syncedInitialDate, setSyncedInitialDate] = useState<string | undefined>(initialDate);
  if (initialDate !== undefined && initialDate !== syncedInitialDate) {
    setSyncedInitialDate(initialDate);
    setSelectedDate(initialDate);
  }
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<DailySnapshot | null>(null);
  const [activeTimeZone, setActiveTimeZone] = useState("UTC");
  const [todayInOwnerTz, setTodayInOwnerTz] = useState<string>(() =>
    getLocalDateString(new Date(), "UTC"),
  );
  const [statusBanner, setStatusBanner] = useState<{
    message: string;
    targetDate?: string;
  } | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [addValues, setAddValues] = useState<MealFormValues>(() =>
    createEmptyMealForm(getLocalDateString(new Date(), "UTC"), "snack"),
  );
  const [addFieldErrors, setAddFieldErrors] = useState<MealFieldErrors>({});
  const [addError, setAddError] = useState<string | null>(null);
  const [addCanRetry, setAddCanRetry] = useState(false);
  const [addSubmitting, setAddSubmitting] = useState(false);
  const pendingClientRequestIdRef = useRef<string | null>(null);

  const [editingMealId, setEditingMealId] = useState<string | null>(null);
  const [editValues, setEditValues] = useState<MealFormValues | null>(null);
  const [editFieldErrors, setEditFieldErrors] = useState<MealFieldErrors>({});
  const [editError, setEditError] = useState<string | null>(null);
  const [editCanRetry, setEditCanRetry] = useState(false);
  const [editSubmitting, setEditSubmitting] = useState(false);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingMealId, setDeletingMealId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<{ mealId: string; message: string } | null>(null);

  const [savingFoodMealId, setSavingFoodMealId] = useState<string | null>(null);
  const [saveFoodValues, setSaveFoodValues] = useState<SavedFoodFormValues | null>(null);
  const [saveFoodFieldErrors, setSaveFoodFieldErrors] = useState<SavedFoodFieldErrors>({});
  const [saveFoodError, setSaveFoodError] = useState<string | null>(null);
  const [saveFoodSubmitting, setSaveFoodSubmitting] = useState(false);

  const [quickAddPending, setQuickAddPending] = useState<PendingQuickAddState | null>(null);
  const [failedQuickAdd, setFailedQuickAdd] = useState<FailedQuickAddState | null>(null);
  const activeQuickAddTokenRef = useRef<number | null>(null);
  const quickAddSeqRef = useRef(0);

  const [quickLogText, setQuickLogText] = useState("");
  const [quickLogMode, setQuickLogMode] = useState<EstimationMode>("hybrid");
  const modeInitializedRef = useRef(false);
  const [estimating, setEstimating] = useState(false);
  const [estimateError, setEstimateError] = useState<string | null>(null);
  const [estimateNeedsSettings, setEstimateNeedsSettings] = useState(false);
  const [estimateEmptyNotice, setEstimateEmptyNotice] = useState(false);
  const [estimationPreview, setEstimationPreview] = useState<EstimationPreviewState | null>(null);
  const [publicSearchOpen, setPublicSearchOpen] = useState(false);
  const [publicSearchCandidate, setPublicSearchCandidate] = useState<PublicFoodCandidate | null>(
    null,
  );
  const estimateAbortRef = useRef<AbortController | null>(null);
  const estimateSeqRef = useRef(0);

  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      estimateAbortRef.current?.abort();
    };
  }, []);

  // Amendment #5: consume one-shot initialDate passed from SavedFoodsView so future
  // manual switches back to Diary do not stay pinned to a historical date.
  useEffect(() => {
    if (initialDate !== undefined) {
      onConsumeInitialDate?.();
    }
  }, [initialDate, onConsumeInitialDate]);

  useEffect(() => {
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    let active = true;

    repository
      .getDailySnapshot(selectedDate)
      .then((loaded) => {
        if (!active || requestSeqRef.current !== seq) {
          return;
        }
        setSnapshot(loaded);
        if (!modeInitializedRef.current) {
          modeInitializedRef.current = true;
          setQuickLogMode(loaded.settings.defaultEstimationMode);
        }
        setActiveTimeZone(loaded.settings.timezone);
        setTodayInOwnerTz(getLocalDateString(new Date(), loaded.settings.timezone));
        setLoadError(null);
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (!active || requestSeqRef.current !== seq) {
          return;
        }
        if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
          onUnauthorized();
          return;
        }
        setSnapshot(null);
        setLoadError("Unable to load Diary Day. Check your connection and retry.");
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [repository, selectedDate, loadAttempt, onUnauthorized]);

  function navigateToDate(nextDate: string | undefined) {
    setLoading(true);
    setLoadError(null);
    setStatusBanner(null);
    setAddSubmitting(false);
    setEditingMealId(null);
    setEditValues(null);
    setEditError(null);
    setEditFieldErrors({});
    setEditCanRetry(false);
    setEditSubmitting(false);
    setConfirmDeleteId(null);
    setDeletingMealId(null);
    setDeleteError(null);
    setSavingFoodMealId(null);
    setSaveFoodValues(null);
    setSaveFoodFieldErrors({});
    setSaveFoodError(null);
    setSaveFoodSubmitting(false);
    setFailedQuickAdd(null);
    estimateAbortRef.current?.abort();
    estimateAbortRef.current = null;
    estimateSeqRef.current += 1;
    setEstimating(false);
    setEstimateError(null);
    setEstimateNeedsSettings(false);
    setEstimateEmptyNotice(false);
    setEstimationPreview(null);
    setPublicSearchOpen(false);
    setPublicSearchCandidate(null);
    if (addOpen) {
      setAddOpen(false);
      pendingClientRequestIdRef.current = null;
    }
    setSelectedDate(nextDate);
    setLoadAttempt((prev) => prev + 1);
  }

  function handleRetryLoad() {
    setLoading(true);
    setLoadError(null);
    setLoadAttempt((prev) => prev + 1);
  }

  function handleOpenAddForm() {
    if (!snapshot) {
      return;
    }
    const defaultSlot = getDefaultMealSlotForTime(new Date(), snapshot.settings.timezone);
    pendingClientRequestIdRef.current = crypto.randomUUID();
    setAddValues(createEmptyMealForm(snapshot.date, defaultSlot));
    setAddFieldErrors({});
    setAddError(null);
    setAddCanRetry(false);
    setAddOpen(true);
    setStatusBanner(null);
  }

  function handleCloseAddForm() {
    setAddOpen(false);
    setAddFieldErrors({});
    setAddError(null);
    setAddCanRetry(false);
    pendingClientRequestIdRef.current = null;
  }

  function handleAddFieldChange<K extends keyof MealFormValues>(
    field: K,
    value: MealFormValues[K],
  ) {
    // Rotate idempotency key whenever the Owner modifies form fields.
    pendingClientRequestIdRef.current = crypto.randomUUID();
    setAddValues((prev) => ({ ...prev, [field]: value }));
    setAddError(null);
    setAddCanRetry(false);
    if (field in addFieldErrors) {
      setAddFieldErrors((prev) => {
        const next = { ...prev };
        delete next[field as MealField];
        return next;
      });
    }
  }

  async function handleSubmitAdd(): Promise<void> {
    if (!snapshot || addSubmitting) {
      return;
    }

    setAddError(null);
    setAddCanRetry(false);

    const parsedNumbers = parseMealNumbers(addValues);
    const clientErrors: MealFieldErrors = { ...parsedNumbers.errors };
    if (!addValues.name.trim()) {
      clientErrors.name = "Meal name is required.";
    }
    if (!isValidIsoDate(addValues.entryDate)) {
      clientErrors.entryDate = "Enter a valid calendar date in YYYY-MM-DD format.";
    }

    if (Object.keys(clientErrors).length > 0) {
      setAddFieldErrors(clientErrors);
      return;
    }

    const clientRequestId = pendingClientRequestIdRef.current ?? crypto.randomUUID();
    pendingClientRequestIdRef.current = clientRequestId;

    const candidate = {
      clientRequestId,
      entryDate: addValues.entryDate,
      mealSlot: addValues.mealSlot === "" ? null : addValues.mealSlot,
      name: addValues.name.trim(),
      kcal: parsedNumbers.kcal as number,
      proteinG: parsedNumbers.proteinG as number,
      carbsG: parsedNumbers.carbsG as number,
      fatG: parsedNumbers.fatG as number,
      source: "user" as const,
      assumption: addValues.assumption.trim() || null,
    };

    const validated = CreateMealRequestSchema.safeParse(candidate);
    if (!validated.success) {
      const formatted = extractMealFieldErrors(validated.error);
      setAddFieldErrors(formatted.fieldErrors ?? {});
      setAddError(formatted.error);
      return;
    }

    const originDate = snapshot.date;
    const originNavSeq = requestSeqRef.current;

    setAddFieldErrors({});
    setAddSubmitting(true);
    try {
      const created = await repository.createMeal(normalizeCreateMealPayload(validated.data));
      setSnapshot((prev) => {
        if (!prev || prev.date !== created.entryDate) {
          return prev;
        }
        return rebuildSnapshotWithMeals(prev, upsertMealInList(prev.meals, created));
      });

      if (requestSeqRef.current !== originNavSeq) {
        return;
      }

      pendingClientRequestIdRef.current = null;
      setAddOpen(false);
      setAddCanRetry(false);

      if (created.entryDate === originDate) {
        setStatusBanner({ message: `Saved "${created.name}".` });
      } else {
        setStatusBanner({
          message: `Saved "${created.name}" to ${created.entryDate}.`,
          targetDate: created.entryDate,
        });
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
        onUnauthorized();
        return;
      }
      if (requestSeqRef.current !== originNavSeq) {
        return;
      }
      if (error instanceof ApiError && error.status === 400) {
        setAddFieldErrors(mapServerMealFieldErrors(error));
        setAddError(error.message);
        setAddCanRetry(false);
      } else {
        // Keep pendingClientRequestIdRef intact so Retry replays the exact same key.
        setAddError("Unable to save meal. Check your connection and retry.");
        setAddCanRetry(true);
      }
    } finally {
      if (requestSeqRef.current === originNavSeq) {
        setAddSubmitting(false);
      }
    }
  }

  function handleStartEdit(meal: MealEntry) {
    setEditingMealId(meal.id);
    setEditValues(mealToFormValues(meal));
    setEditFieldErrors({});
    setEditError(null);
    setEditCanRetry(false);
    setConfirmDeleteId(null);
    setDeleteError(null);
    setSavingFoodMealId(null);
    setSaveFoodValues(null);
    setSaveFoodFieldErrors({});
    setSaveFoodError(null);
  }

  function handleStartSaveAsFood(meal: MealEntry) {
    setSavingFoodMealId(meal.id);
    setSaveFoodValues(mealToSavedFoodFormValues(meal));
    setSaveFoodFieldErrors({});
    setSaveFoodError(null);
    setEditingMealId(null);
    setEditValues(null);
    setConfirmDeleteId(null);
    setDeleteError(null);
  }

  function handleSaveFoodFieldChange<K extends keyof SavedFoodFormValues>(
    field: K,
    value: SavedFoodFormValues[K],
  ) {
    setSaveFoodValues((prev) => (prev ? { ...prev, [field]: value } : prev));
    setSaveFoodError(null);
    if (field in saveFoodFieldErrors) {
      setSaveFoodFieldErrors((prev) => {
        const next = { ...prev };
        delete next[field as SavedFoodField];
        return next;
      });
    }
  }

  async function handleSubmitSaveAsFood(): Promise<void> {
    if (!saveFoodValues || saveFoodSubmitting) {
      return;
    }
    const parsed = parseSavedFoodFormValues(saveFoodValues);
    if (!parsed.payload) {
      setSaveFoodFieldErrors(parsed.errors);
      setSaveFoodError(parsed.summaryError ?? null);
      return;
    }

    const originNavSeq = requestSeqRef.current;
    setSaveFoodFieldErrors({});
    setSaveFoodError(null);
    setSaveFoodSubmitting(true);
    try {
      const created = await repository.createSavedFood(parsed.payload);
      if (!mountedRef.current || requestSeqRef.current !== originNavSeq) {
        return;
      }
      // Leave historical Meal Entry untouched (Immutable Snapshot).
      setSavingFoodMealId(null);
      setSaveFoodValues(null);
      setStatusBanner({ message: `Saved "${created.name}" to Saved Foods.` });
    } catch (error: unknown) {
      if (!mountedRef.current) {
        return;
      }
      if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
        onUnauthorized();
        return;
      }
      if (requestSeqRef.current !== originNavSeq) {
        return;
      }
      if (error instanceof ApiError && (error.status === 400 || error.status === 409)) {
        const mapped = mapServerSavedFoodFieldErrors(error);
        setSaveFoodFieldErrors(mapped);
        setSaveFoodError(Object.keys(mapped).length > 0 ? null : error.message);
      } else {
        setSaveFoodError("Unable to save food. Check your connection and retry.");
      }
    } finally {
      if (mountedRef.current && requestSeqRef.current === originNavSeq) {
        setSaveFoodSubmitting(false);
      }
    }
  }

  function handleCancelEdit() {
    setEditingMealId(null);
    setEditValues(null);
    setEditFieldErrors({});
    setEditError(null);
    setEditCanRetry(false);
  }

  function handleEditFieldChange<K extends keyof MealFormValues>(
    field: K,
    value: MealFormValues[K],
  ) {
    setEditValues((prev) => (prev ? { ...prev, [field]: value } : prev));
    setEditError(null);
    setEditCanRetry(false);
    if (field in editFieldErrors) {
      setEditFieldErrors((prev) => {
        const next = { ...prev };
        delete next[field as MealField];
        return next;
      });
    }
  }

  async function handleSubmitEdit(mealId: string): Promise<void> {
    if (!snapshot || !editValues || editSubmitting) {
      return;
    }

    setEditError(null);
    setEditCanRetry(false);

    const parsedNumbers = parseMealNumbers(editValues);
    const clientErrors: MealFieldErrors = { ...parsedNumbers.errors };
    if (!editValues.name.trim()) {
      clientErrors.name = "Meal name is required.";
    }
    if (!isValidIsoDate(editValues.entryDate)) {
      clientErrors.entryDate = "Enter a valid calendar date in YYYY-MM-DD format.";
    }

    if (Object.keys(clientErrors).length > 0) {
      setEditFieldErrors(clientErrors);
      return;
    }

    const candidate = {
      entryDate: editValues.entryDate,
      mealSlot: editValues.mealSlot === "" ? null : editValues.mealSlot,
      name: editValues.name.trim(),
      kcal: parsedNumbers.kcal as number,
      proteinG: parsedNumbers.proteinG as number,
      carbsG: parsedNumbers.carbsG as number,
      fatG: parsedNumbers.fatG as number,
      assumption: editValues.assumption.trim() || null,
    };

    const validated = UpdateMealRequestSchema.safeParse(candidate);
    if (!validated.success) {
      const formatted = extractMealFieldErrors(validated.error);
      setEditFieldErrors(formatted.fieldErrors ?? {});
      setEditError(formatted.error);
      return;
    }

    const originDate = snapshot.date;
    const originNavSeq = requestSeqRef.current;

    setEditFieldErrors({});
    setEditSubmitting(true);
    try {
      const updated = await repository.updateMeal(
        mealId,
        normalizeUpdateMealPayload(validated.data),
      );
      setSnapshot((prev) => {
        if (!prev) {
          return prev;
        }
        if (prev.date === updated.entryDate) {
          return rebuildSnapshotWithMeals(prev, upsertMealInList(prev.meals, updated));
        }
        if (prev.date === originDate) {
          return rebuildSnapshotWithMeals(
            prev,
            prev.meals.filter((entry) => entry.id !== updated.id),
          );
        }
        return prev;
      });

      if (requestSeqRef.current !== originNavSeq) {
        return;
      }

      setEditingMealId(null);
      setEditValues(null);
      setEditCanRetry(false);

      if (updated.entryDate === originDate) {
        setStatusBanner({ message: `Updated "${updated.name}".` });
      } else {
        setStatusBanner({
          message: `Moved meal to ${updated.entryDate}.`,
          targetDate: updated.entryDate,
        });
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
        onUnauthorized();
        return;
      }
      if (requestSeqRef.current !== originNavSeq) {
        return;
      }
      if (error instanceof ApiError && error.status === 400) {
        setEditFieldErrors(mapServerMealFieldErrors(error));
        setEditError(error.message);
        setEditCanRetry(false);
      } else {
        setEditError("Unable to update meal. Check your connection and retry.");
        setEditCanRetry(true);
      }
    } finally {
      if (requestSeqRef.current === originNavSeq) {
        setEditSubmitting(false);
      }
    }
  }

  async function handleConfirmDelete(meal: MealEntry): Promise<void> {
    if (deletingMealId) {
      return;
    }

    const originDate = snapshot?.date ?? null;
    const originNavSeq = requestSeqRef.current;

    setDeletingMealId(meal.id);
    setDeleteError(null);
    try {
      await repository.deleteMeal(meal.id);
      setSnapshot((prev) => {
        if (!prev || prev.date !== originDate) {
          return prev;
        }
        return rebuildSnapshotWithMeals(
          prev,
          prev.meals.filter((entry) => entry.id !== meal.id),
        );
      });

      if (requestSeqRef.current !== originNavSeq) {
        return;
      }

      setConfirmDeleteId(null);
      setStatusBanner({ message: `Deleted "${meal.name}".` });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
        onUnauthorized();
        return;
      }
      if (requestSeqRef.current !== originNavSeq) {
        return;
      }
      setDeleteError({
        mealId: meal.id,
        message: "Unable to delete meal. Check your connection and retry.",
      });
    } finally {
      if (requestSeqRef.current === originNavSeq) {
        setDeletingMealId(null);
      }
    }
  }

  async function executeQuickAdd(
    amountMl: number,
    entryDate: string,
    clientRequestId: string,
  ): Promise<void> {
    if (activeQuickAddTokenRef.current !== null) {
      return;
    }

    const token = quickAddSeqRef.current + 1;
    quickAddSeqRef.current = token;
    activeQuickAddTokenRef.current = token;
    const originNavSeq = requestSeqRef.current;

    setFailedQuickAdd(null);
    setQuickAddPending({ amountMl, entryDate });
    try {
      const created = await repository.createHydration({
        clientRequestId,
        entryDate,
        amountMl,
        source: "quick_add",
      });
      if (!mountedRef.current) {
        return;
      }
      setSnapshot((prev) => {
        if (!prev || prev.date !== created.entryDate) {
          return prev;
        }
        return rebuildSnapshotWithHydration(prev, upsertHydrationInList(prev.hydration, created));
      });
      if (requestSeqRef.current === originNavSeq) {
        setStatusBanner(
          created.entryDate === entryDate
            ? { message: `Added ${created.amountMl} ml.` }
            : {
                message: `Saved ${created.amountMl} ml to ${created.entryDate}.`,
                targetDate: created.entryDate,
              },
        );
      }
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
        onUnauthorized();
        return;
      }
      if (requestSeqRef.current === originNavSeq) {
        setFailedQuickAdd({ amountMl, entryDate, clientRequestId });
      }
    } finally {
      if (activeQuickAddTokenRef.current === token) {
        activeQuickAddTokenRef.current = null;
      }
      if (mountedRef.current) {
        setQuickAddPending(null);
      }
    }
  }

  async function handleQuickAdd(amountMl: number): Promise<void> {
    if (!snapshot) {
      return;
    }
    await executeQuickAdd(amountMl, snapshot.date, crypto.randomUUID());
  }

  async function handleRetryQuickAdd(): Promise<void> {
    if (!failedQuickAdd) {
      return;
    }
    await executeQuickAdd(
      failedQuickAdd.amountMl,
      failedQuickAdd.entryDate,
      failedQuickAdd.clientRequestId,
    );
  }

  function handleHydrationCreated(
    created: HydrationEntry,
    originDate: string,
    originNavSeq: number,
  ): void {
    if (!mountedRef.current) {
      return;
    }
    setSnapshot((prev) => {
      if (!prev || prev.date !== created.entryDate) {
        return prev;
      }
      return rebuildSnapshotWithHydration(prev, upsertHydrationInList(prev.hydration, created));
    });
    if (requestSeqRef.current !== originNavSeq) {
      return;
    }
    setStatusBanner(
      created.entryDate === originDate
        ? { message: `Added ${created.amountMl} ml.` }
        : {
            message: `Saved ${created.amountMl} ml to ${created.entryDate}.`,
            targetDate: created.entryDate,
          },
    );
  }

  function handleHydrationUpdated(
    updated: HydrationEntry,
    originDate: string,
    originNavSeq: number,
  ): void {
    if (!mountedRef.current) {
      return;
    }
    setSnapshot((prev) => {
      if (!prev) {
        return prev;
      }
      if (prev.date === updated.entryDate) {
        return rebuildSnapshotWithHydration(prev, upsertHydrationInList(prev.hydration, updated));
      }
      if (prev.date === originDate) {
        return rebuildSnapshotWithHydration(
          prev,
          prev.hydration.filter((entry) => entry.id !== updated.id),
        );
      }
      return prev;
    });
    if (requestSeqRef.current !== originNavSeq) {
      return;
    }
    setStatusBanner(
      updated.entryDate === originDate
        ? { message: `Updated hydration entry to ${updated.amountMl} ml.` }
        : {
            message: `Moved hydration entry to ${updated.entryDate}.`,
            targetDate: updated.entryDate,
          },
    );
  }

  function handleHydrationDeleted(
    deleted: HydrationEntry,
    originDate: string,
    originNavSeq: number,
  ): void {
    if (!mountedRef.current) {
      return;
    }
    setSnapshot((prev) => {
      if (!prev || prev.date !== originDate) {
        return prev;
      }
      return rebuildSnapshotWithHydration(
        prev,
        prev.hydration.filter((entry) => entry.id !== deleted.id),
      );
    });
    if (requestSeqRef.current !== originNavSeq) {
      return;
    }
    setStatusBanner({ message: `Deleted ${deleted.amountMl} ml entry.` });
  }

  function handleHydrationUnauthorized(): void {
    if (mountedRef.current && onUnauthorized) {
      onUnauthorized();
    }
  }

  function openManualFormWithRawText(rawText: string) {
    if (!snapshot) {
      return;
    }
    const trimmed = rawText.trim();
    const defaultSlot = getDefaultMealSlotForTime(new Date(), snapshot.settings.timezone);
    pendingClientRequestIdRef.current = crypto.randomUUID();
    setAddValues({
      ...createEmptyMealForm(snapshot.date, defaultSlot),
      name: trimmed.slice(0, MEAL_NAME_MAX),
      assumption: trimmed.length > MEAL_NAME_MAX ? trimmed.slice(0, MEAL_ASSUMPTION_MAX) : "",
    });
    setAddFieldErrors({});
    setAddError(null);
    setAddCanRetry(false);
    setAddOpen(true);
  }

  function formatEstimateError(error: unknown): { message: string; needsSettings: boolean } {
    if (error instanceof ApiError) {
      if (repository.mode === "demo") {
        if (error.code === "missing_api_key" || error.code === "invalid_api_key") {
          return { message: error.message, needsSettings: true };
        }
        if (error.status === 503 && error.code === "upstream_unavailable") {
          return { message: error.message, needsSettings: false };
        }
        if (error.status === 502 && error.code === "invalid_output") {
          return {
            message:
              "AI estimation returned an unusable response. Try again or add your meal manually below.",
            needsSettings: false,
          };
        }
      }
      if (error.status === 429) {
        return {
          message:
            error.retryAfterSeconds !== undefined
              ? `AI estimation quota exceeded. Retry in ${error.retryAfterSeconds}s or add your meal manually below.`
              : "AI estimation quota exceeded. Try again shortly or add your meal manually below.",
          needsSettings: false,
        };
      }
      if (error.status === 503 && error.code === "missing_api_key") {
        return {
          message: "AI estimation is not configured on this server. Add your meal manually below.",
          needsSettings: false,
        };
      }
      if (error.status === 504) {
        return {
          message: "AI estimation timed out. Try again or add your meal manually below.",
          needsSettings: false,
        };
      }
      if (error.status === 502) {
        return {
          message:
            "AI estimation returned an unusable response. Try again or add your meal manually below.",
          needsSettings: false,
        };
      }
      if (error.status === 400) {
        return { message: error.message, needsSettings: false };
      }
    }
    return {
      message: "Unable to estimate meal right now. Add your meal manually below.",
      needsSettings: false,
    };
  }

  async function handleQuickLogSubmit(): Promise<void> {
    if (!snapshot || estimating) {
      return;
    }

    // Amendment #6: manual mode opens MealForm directly with zero network call.
    if (quickLogMode === "manual") {
      setEstimateError(null);
      setEstimateNeedsSettings(false);
      setEstimateEmptyNotice(false);
      setEstimationPreview(null);
      openManualFormWithRawText(quickLogText);
      return;
    }

    const trimmed = quickLogText.trim();
    if (!trimmed) {
      setEstimateError("Describe what you ate or drank before estimating.");
      setEstimateNeedsSettings(false);
      setEstimateEmptyNotice(false);
      return;
    }

    estimateAbortRef.current?.abort();
    const controller = new AbortController();
    estimateAbortRef.current = controller;
    const seq = estimateSeqRef.current + 1;
    estimateSeqRef.current = seq;
    const originNavSeq = requestSeqRef.current;

    setEstimateError(null);
    setEstimateNeedsSettings(false);
    setEstimateEmptyNotice(false);
    setEstimationPreview(null);
    setStatusBanner(null);
    setEstimating(true);

    try {
      const response = await repository.estimateMeal(
        { text: trimmed, mode: quickLogMode, entryDate: snapshot.date },
        controller.signal,
      );
      if (
        !mountedRef.current ||
        estimateSeqRef.current !== seq ||
        requestSeqRef.current !== originNavSeq
      ) {
        return;
      }

      if (response.fallbackSuggested) {
        openManualFormWithRawText(trimmed);
        return;
      }

      // Amendment #4: explicit notice + one-click Add manually when extraction returns empty.
      if (response.items.length === 0 && response.waterMl === 0) {
        setEstimateEmptyNotice(true);
        return;
      }

      const fallbackSlot =
        response.inferredMealSlot ??
        getDefaultMealSlotForTime(new Date(), snapshot.settings.timezone);
      const draftItems: DraftMealItem[] = response.items.map((item) => ({
        key: crypto.randomUUID(),
        clientRequestId: crypto.randomUUID(),
        included: true,
        name: item.name,
        mealSlot: item.mealSlot ?? fallbackSlot,
        kcal: String(item.kcal),
        proteinG: String(item.proteinG),
        carbsG: String(item.carbsG),
        fatG: String(item.fatG),
        assumption: item.assumption ?? "",
        source: item.source,
        confidence: item.confidence,
        savedFoodId: item.savedFoodId,
        loggedAmount: item.loggedAmount,
        loggedUnit: item.loggedUnit,
        fieldErrors: {},
        error: null,
        savedFoodMissing: false,
      }));
      const hydrationDraft: DraftHydrationItem | null =
        response.waterMl > 0
          ? {
              clientRequestId: crypto.randomUUID(),
              included: true,
              amountMl: String(response.waterMl),
              error: null,
            }
          : null;

      setAddOpen(false);
      setPublicSearchOpen(false);
      setPublicSearchCandidate(null);
      setEstimationPreview({
        providerId: response.providerId,
        rawInput: response.rawInput,
        items: draftItems,
        hydration: hydrationDraft,
        confirming: false,
        summaryError: null,
      });
    } catch (error: unknown) {
      if (controller.signal.aborted) {
        return;
      }
      if (
        !mountedRef.current ||
        estimateSeqRef.current !== seq ||
        requestSeqRef.current !== originNavSeq
      ) {
        return;
      }
      if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
        onUnauthorized();
        return;
      }
      const formattedError = formatEstimateError(error);
      setEstimateError(formattedError.message);
      setEstimateNeedsSettings(formattedError.needsSettings);
      openManualFormWithRawText(trimmed);
    } finally {
      if (mountedRef.current && estimateSeqRef.current === seq) {
        setEstimating(false);
        if (estimateAbortRef.current === controller) {
          estimateAbortRef.current = null;
        }
      }
    }
  }

  function handleApplyPublicFoodToNewPreview(
    candidate: PublicFoodCandidate,
    scaled: ScaledNutritionResult,
  ) {
    if (!snapshot) {
      return;
    }
    const defaultSlot = getDefaultMealSlotForTime(new Date(), snapshot.settings.timezone);
    const draftItem: DraftMealItem = {
      key: crypto.randomUUID(),
      clientRequestId: crypto.randomUUID(),
      included: true,
      name: candidate.name,
      mealSlot: defaultSlot,
      kcal: String(scaled.kcal),
      proteinG: String(scaled.proteinG),
      carbsG: String(scaled.carbsG),
      fatG: String(scaled.fatG),
      assumption: buildPublicFoodProvenance(candidate, scaled.loggedAmount),
      source: "estimated",
      confidence: candidate.incompleteMacros ? "low" : "high",
      savedFoodId: null,
      loggedAmount: scaled.loggedAmount,
      loggedUnit: candidate.referenceUnit,
      fieldErrors: {},
      error: null,
      savedFoodMissing: false,
    };
    setAddOpen(false);
    setEstimateError(null);
    setEstimateEmptyNotice(false);
    setPublicSearchOpen(false);
    setPublicSearchCandidate(null);
    setEstimationPreview({
      providerId: PUBLIC_DATASET_PROVIDER_ID,
      rawInput: candidate.name,
      items: [draftItem],
      hydration: null,
      confirming: false,
      summaryError: null,
    });
  }

  function handleApplyPublicFoodToPreviewItem(
    itemKey: string,
    candidate: PublicFoodCandidate,
    scaled: ScaledNutritionResult,
  ) {
    setEstimationPreview((prev) => {
      if (!prev) {
        return prev;
      }
      return {
        ...prev,
        summaryError: null,
        items: prev.items.map((item) =>
          item.key === itemKey
            ? {
                ...item,
                clientRequestId: crypto.randomUUID(),
                name: candidate.name,
                kcal: String(scaled.kcal),
                proteinG: String(scaled.proteinG),
                carbsG: String(scaled.carbsG),
                fatG: String(scaled.fatG),
                assumption: buildPublicFoodProvenance(candidate, scaled.loggedAmount),
                source: "estimated",
                confidence: candidate.incompleteMacros ? "low" : "high",
                savedFoodId: null,
                loggedAmount: scaled.loggedAmount,
                loggedUnit: candidate.referenceUnit,
                fieldErrors: {},
                error: null,
                savedFoodMissing: false,
              }
            : item,
        ),
      };
    });
  }

  function handlePreviewItemChange<
    K extends
      | "included"
      | "name"
      | "mealSlot"
      | "kcal"
      | "proteinG"
      | "carbsG"
      | "fatG"
      | "assumption",
  >(itemKey: string, field: K, value: DraftMealItem[K]) {
    const nextRequestId = field !== "included" ? crypto.randomUUID() : null;
    setEstimationPreview((prev) => {
      if (!prev) {
        return prev;
      }
      return {
        ...prev,
        summaryError: null,
        items: prev.items.map((item) => {
          if (item.key !== itemKey) {
            return item;
          }
          const nextFieldErrors = { ...item.fieldErrors };
          if (field !== "included") {
            delete nextFieldErrors[field as MealField];
          }
          return {
            ...item,
            [field]: value,
            clientRequestId: nextRequestId ?? item.clientRequestId,
            fieldErrors: nextFieldErrors,
            error: null,
            savedFoodMissing: false,
          };
        }),
      };
    });
  }

  function handlePreviewHydrationChange(
    patch: Partial<Pick<DraftHydrationItem, "included" | "amountMl">>,
  ) {
    const nextRequestId = patch.amountMl !== undefined ? crypto.randomUUID() : null;
    setEstimationPreview((prev) => {
      if (!prev || !prev.hydration) {
        return prev;
      }
      return {
        ...prev,
        summaryError: null,
        hydration: {
          ...prev.hydration,
          ...patch,
          clientRequestId: nextRequestId ?? prev.hydration.clientRequestId,
          error: null,
        },
      };
    });
  }

  async function persistPreviewItems(
    targetPreview: EstimationPreviewState,
    includeHydration: boolean,
  ): Promise<void> {
    if (!snapshot || targetPreview.confirming) {
      return;
    }

    const originDate = snapshot.date;
    const originNavSeq = requestSeqRef.current;

    let hasClientValidationError = false;
    const validatedItems = targetPreview.items.map((item) => {
      if (!item.included) {
        return { item, payload: null, nextFieldErrors: {} as MealFieldErrors, error: null };
      }
      const parsedNums = parseMealNumbers(item);
      const clientErrors: MealFieldErrors = { ...parsedNums.errors };
      if (!item.name.trim()) {
        clientErrors.name = "Meal name is required.";
      }
      if (Object.keys(clientErrors).length > 0) {
        hasClientValidationError = true;
        return { item, payload: null, nextFieldErrors: clientErrors, error: null };
      }

      const candidate = {
        clientRequestId: item.clientRequestId,
        entryDate: originDate,
        mealSlot: item.mealSlot === "" ? null : item.mealSlot,
        name: item.name.trim(),
        kcal: parsedNums.kcal as number,
        proteinG: parsedNums.proteinG as number,
        carbsG: parsedNums.carbsG as number,
        fatG: parsedNums.fatG as number,
        source: item.source,
        assumption: item.assumption.trim() || null,
        rawInput: targetPreview.rawInput,
        savedFoodId: item.source === "saved_food" ? item.savedFoodId : null,
        loggedAmount: item.loggedAmount,
        loggedUnit: item.loggedUnit,
      };
      const parsed = CreateMealRequestSchema.safeParse(candidate);
      if (!parsed.success) {
        hasClientValidationError = true;
        const formatted = extractMealFieldErrors(parsed.error);
        return {
          item,
          payload: null,
          nextFieldErrors: formatted.fieldErrors ?? {},
          error: formatted.error,
        };
      }
      return {
        item,
        payload: normalizeCreateMealPayload(parsed.data),
        nextFieldErrors: {} as MealFieldErrors,
        error: null,
      };
    });

    let hydrationPayload: ReturnType<typeof normalizeCreateHydrationPayload> | null = null;
    let hydrationValidationError: string | null = null;
    if (includeHydration && targetPreview.hydration && targetPreview.hydration.included) {
      const parsedAmount = parseStrictInteger(targetPreview.hydration.amountMl, "Hydration (ml)");
      if (parsedAmount.error || parsedAmount.value === undefined) {
        hasClientValidationError = true;
        hydrationValidationError = parsedAmount.error ?? "Enter a whole number of milliliters.";
      } else {
        const parsedHyd = CreateHydrationRequestSchema.safeParse({
          clientRequestId: targetPreview.hydration.clientRequestId,
          entryDate: originDate,
          amountMl: parsedAmount.value,
          source: "estimated",
        });
        if (!parsedHyd.success) {
          hasClientValidationError = true;
          hydrationValidationError =
            parsedHyd.error.issues[0]?.message ?? "Invalid hydration amount.";
        } else {
          hydrationPayload = normalizeCreateHydrationPayload(parsedHyd.data);
        }
      }
    }

    if (hasClientValidationError) {
      setEstimationPreview({
        ...targetPreview,
        confirming: false,
        summaryError: "Fix the highlighted fields before saving.",
        items: validatedItems.map((entry) => ({
          ...entry.item,
          fieldErrors: entry.nextFieldErrors,
          error: entry.error,
          savedFoodMissing: false,
        })),
        hydration: targetPreview.hydration
          ? { ...targetPreview.hydration, error: hydrationValidationError }
          : null,
      });
      return;
    }

    setEstimationPreview({
      ...targetPreview,
      confirming: true,
      summaryError: null,
    });

    const remainingItems: DraftMealItem[] = [];
    let savedMealCount = 0;
    let savedHydrationMl: number | null = null;

    for (const entry of validatedItems) {
      if (!entry.item.included) {
        continue;
      }
      if (!entry.payload) {
        remainingItems.push(entry.item);
        continue;
      }
      try {
        const created = await repository.createMeal(entry.payload);
        savedMealCount += 1;
        setSnapshot((prev) => {
          if (!prev || prev.date !== created.entryDate) {
            return prev;
          }
          return rebuildSnapshotWithMeals(prev, upsertMealInList(prev.meals, created));
        });
      } catch (error: unknown) {
        if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
          if (mountedRef.current) {
            onUnauthorized();
          }
          return;
        }
        if (error instanceof ApiError && error.status === 400 && error.fieldErrors?.savedFoodId) {
          remainingItems.push({
            ...entry.item,
            error: error.fieldErrors.savedFoodId,
            savedFoodMissing: true,
          });
        } else if (error instanceof ApiError && error.status === 400) {
          remainingItems.push({
            ...entry.item,
            fieldErrors: mapServerMealFieldErrors(error),
            error: error.message,
            savedFoodMissing: false,
          });
        } else {
          // Keep original clientRequestId intact for safe idempotent retry.
          remainingItems.push({
            ...entry.item,
            error: "Unable to save meal. Check your connection and retry.",
            savedFoodMissing: false,
          });
        }
      }
    }

    let remainingHydration: DraftHydrationItem | null = targetPreview.hydration;
    if (includeHydration && hydrationPayload && targetPreview.hydration) {
      try {
        const createdHyd = await repository.createHydration(hydrationPayload);
        savedHydrationMl = createdHyd.amountMl;
        remainingHydration = null;
        setSnapshot((prev) => {
          if (!prev || prev.date !== createdHyd.entryDate) {
            return prev;
          }
          return rebuildSnapshotWithHydration(
            prev,
            upsertHydrationInList(prev.hydration, createdHyd),
          );
        });
      } catch (error: unknown) {
        if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
          if (mountedRef.current) {
            onUnauthorized();
          }
          return;
        }
        remainingHydration = {
          ...targetPreview.hydration,
          error:
            error instanceof ApiError && error.status === 400
              ? error.message
              : "Unable to save hydration. Check your connection and retry.",
        };
      }
    } else if (includeHydration && targetPreview.hydration && !targetPreview.hydration.included) {
      remainingHydration = null;
    }

    if (!mountedRef.current || requestSeqRef.current !== originNavSeq) {
      return;
    }

    const hasRemainingErrors =
      remainingItems.length > 0 ||
      (remainingHydration !== null && remainingHydration.error !== null);

    if (hasRemainingErrors) {
      setEstimationPreview({
        ...targetPreview,
        items: remainingItems,
        hydration: remainingHydration,
        confirming: false,
        summaryError:
          savedMealCount > 0 || savedHydrationMl !== null
            ? "Some items were saved. Review and retry the remaining item(s)."
            : "Unable to save draft items. Review the errors below and retry.",
      });
      return;
    }

    setEstimationPreview(null);
    setQuickLogText("");
    setEstimateError(null);
    setEstimateNeedsSettings(false);
    setEstimateEmptyNotice(false);
    const parts: string[] = [];
    if (savedMealCount > 0) {
      parts.push(`${savedMealCount} ${savedMealCount === 1 ? "meal" : "meals"}`);
    }
    if (savedHydrationMl !== null) {
      parts.push(`${savedHydrationMl} ml hydration`);
    }
    setStatusBanner({
      message: parts.length > 0 ? `Saved ${parts.join(" and ")}.` : "Nothing saved.",
    });
  }

  async function handleConfirmPreview(): Promise<void> {
    if (!estimationPreview) {
      return;
    }
    await persistPreviewItems(estimationPreview, true);
  }

  function handleUnlinkAndRetryItem(itemKey: string) {
    if (!estimationPreview || estimationPreview.confirming) {
      return;
    }
    const targetItem = estimationPreview.items.find((item) => item.key === itemKey);
    if (!targetItem) {
      return;
    }
    const unlinkedItem: DraftMealItem = {
      ...targetItem,
      clientRequestId: crypto.randomUUID(),
      source: "estimated",
      savedFoodId: null,
      loggedAmount: null,
      loggedUnit: null,
      fieldErrors: {},
      error: null,
      savedFoodMissing: false,
    };
    const nextPreview: EstimationPreviewState = {
      ...estimationPreview,
      items: estimationPreview.items.map((item) => (item.key === itemKey ? unlinkedItem : item)),
    };
    void persistPreviewItems(nextPreview, true);
  }

  const groupedMeals = useMemo(() => {
    const groups = new Map<MealSlotGroupKey, MealEntry[]>();
    for (const key of SLOT_ORDER) {
      groups.set(key, []);
    }
    if (!snapshot) {
      return groups;
    }
    for (const meal of snapshot.meals) {
      const key: MealSlotGroupKey = meal.mealSlot ?? "uncategorized";
      groups.get(key)?.push(meal);
    }
    return groups;
  }, [snapshot]);

  const displayDate = selectedDate ?? snapshot?.date;

  if (!displayDate) {
    if (loading) {
      return (
        <section className="m3-card" aria-busy="true">
          <output className="muted-text">Loading Diary Day...</output>
        </section>
      );
    }

    return (
      <section className="m3-card stack-md" aria-labelledby="diary-error-heading">
        <h2 id="diary-error-heading" className="section-title">
          Diary
        </h2>
        <div className="m3-banner-error stack-sm" role="alert">
          <span>{loadError ?? "Unable to load Diary Day."}</span>
          <div>
            <button type="button" className="m3-btn-outlined" onClick={handleRetryLoad}>
              Retry
            </button>
          </div>
        </div>
      </section>
    );
  }

  const isToday = displayDate === todayInOwnerTz;

  const dateNavCard = (
    <section className="m3-card diary-date-nav" aria-label="Diary date navigation">
      <div className="diary-date-controls">
        <button
          type="button"
          className="m3-btn-outlined"
          aria-label="Previous day"
          onClick={() => navigateToDate(shiftIsoDate(displayDate, -1))}
        >
          Previous
        </button>
        <input
          type="date"
          aria-label="Diary date"
          className="m3-input diary-date-input"
          value={displayDate}
          onChange={(event) => {
            const nextDate = event.target.value;
            if (isValidIsoDate(nextDate)) {
              navigateToDate(nextDate);
            }
          }}
        />
        <button
          type="button"
          className="m3-btn-outlined"
          aria-label="Next day"
          onClick={() => navigateToDate(shiftIsoDate(displayDate, 1))}
        >
          Next
        </button>
      </div>

      <button
        type="button"
        className="m3-btn-outlined"
        disabled={isToday}
        onClick={() => {
          const freshToday = getLocalDateString(new Date(), activeTimeZone);
          setTodayInOwnerTz(freshToday);
          navigateToDate(freshToday);
        }}
      >
        Today
      </button>
    </section>
  );

  if (loading) {
    return (
      <div className="stack-md">
        {dateNavCard}
        <section className="m3-card" aria-busy="true">
          <output className="muted-text">Loading Diary Day...</output>
        </section>
      </div>
    );
  }

  if (loadError || !snapshot) {
    return (
      <div className="stack-md">
        {dateNavCard}
        <section className="m3-card stack-md" aria-labelledby="diary-error-heading">
          <h2 id="diary-error-heading" className="section-title">
            Diary
          </h2>
          <div className="m3-banner-error stack-sm" role="alert">
            <span>{loadError ?? "Unable to load Diary Day."}</span>
            <div>
              <button type="button" className="m3-btn-outlined" onClick={handleRetryLoad}>
                Retry
              </button>
            </div>
          </div>
        </section>
      </div>
    );
  }

  const { summary, settings } = snapshot;
  const kcalPercent =
    summary.kcalTarget > 0 ? Math.round((summary.totalKcal / summary.kcalTarget) * 100) : 0;
  const kcalDelta = summary.kcalTarget - summary.totalKcal;
  const isKcalOver = summary.totalKcal > summary.kcalTarget;

  return (
    <div className="stack-md">
      {dateNavCard}

      {statusBanner ? (
        <div className="m3-banner-success diary-status-banner">
          <output>{statusBanner.message}</output>
          {statusBanner.targetDate ? (
            <button
              type="button"
              className="m3-btn-outlined"
              onClick={() => navigateToDate(statusBanner.targetDate)}
            >
              View {statusBanner.targetDate}
            </button>
          ) : null}
        </div>
      ) : null}

      <section className="m3-card stack-md" aria-label="Daily Targets summary">
        <div className="row-between">
          <div className="stack-xs">
            <span className="muted-text">Calories ({snapshot.date})</span>
            <div className="diary-kcal-value">
              {summary.totalKcal} / {summary.kcalTarget} kcal
            </div>
            <span className="muted-text">
              {isKcalOver
                ? `${Math.abs(kcalDelta)} kcal over target`
                : `${kcalDelta} kcal remaining`}
            </span>
          </div>
          <span className="m3-chip">{kcalPercent}%</span>
        </div>

        <progress
          className={`m3-progress${isKcalOver ? " m3-progress-over" : ""}`}
          aria-label="Daily calories progress"
          aria-valuetext={`${summary.totalKcal} of ${summary.kcalTarget} kcal (${kcalPercent}%)`}
          value={Math.min(summary.totalKcal, summary.kcalTarget)}
          max={summary.kcalTarget}
        />

        <div className="diary-macro-grid">
          <MacroProgressTile
            label="Protein"
            value={summary.totalProteinG}
            target={summary.proteinTargetG}
          />
          <MacroProgressTile
            label="Carbs"
            value={summary.totalCarbsG}
            target={summary.carbsTargetG}
          />
          <MacroProgressTile label="Fat" value={summary.totalFatG} target={summary.fatTargetG} />
        </div>
      </section>

      <HydrationCard
        key={snapshot.date}
        date={snapshot.date}
        entries={snapshot.hydration}
        totalWaterMl={summary.totalWaterMl}
        waterTargetMl={summary.waterTargetMl}
        timeZone={settings.timezone}
        repository={repository}
        quickAddPending={quickAddPending}
        failedQuickAdd={failedQuickAdd}
        onQuickAdd={handleQuickAdd}
        onRetryQuickAdd={handleRetryQuickAdd}
        onDismissFailedQuickAdd={() => setFailedQuickAdd(null)}
        getNavSeq={() => requestSeqRef.current}
        onHydrationCreated={handleHydrationCreated}
        onHydrationUpdated={handleHydrationUpdated}
        onHydrationDeleted={handleHydrationDeleted}
        onUnauthorized={onUnauthorized ? handleHydrationUnauthorized : undefined}
      />

      <section className="m3-card stack-md" aria-labelledby="diary-meals-heading">
        <div className="row-between">
          <div className="stack-xs">
            <h2 id="diary-meals-heading" className="section-title">
              Meals
            </h2>
            <span className="muted-text">
              {snapshot.meals.length} {snapshot.meals.length === 1 ? "entry" : "entries"} ·{" "}
              {settings.timezone}
            </span>
          </div>
          {!addOpen ? (
            <button type="button" className="m3-btn-filled" onClick={handleOpenAddForm}>
              Add meal
            </button>
          ) : null}
        </div>

        <form
          className="m3-card-tonal stack-sm"
          aria-label="Quick log meal description"
          onSubmit={(event) => {
            event.preventDefault();
            void handleQuickLogSubmit();
          }}
        >
          <label htmlFor="quick-log-input" className="field-label">
            Quick log (text or keyboard dictation)
          </label>
          <textarea
            id="quick-log-input"
            className="m3-input quick-log-textarea"
            maxLength={MEAL_RAW_INPUT_MAX}
            autoCapitalize="sentences"
            spellCheck
            placeholder='e.g. "200g rolled oats" or "2 eggs, toast, and 300ml water"'
            value={quickLogText}
            disabled={estimating}
            onChange={(event) => {
              setQuickLogText(event.target.value);
              setEstimateError(null);
              setEstimateEmptyNotice(false);
            }}
          />
          <div className="quick-log-controls">
            <select
              aria-label="Estimation mode"
              className="m3-input m3-select quick-log-mode"
              value={quickLogMode}
              disabled={estimating}
              onChange={(event) => {
                setQuickLogMode(event.target.value as EstimationMode);
                setEstimateError(null);
                setEstimateEmptyNotice(false);
              }}
            >
              <option value="hybrid">Hybrid (Saved Foods + AI)</option>
              <option value="ai_only">AI only</option>
              <option value="manual">Manual only</option>
            </select>
            <button type="submit" className="m3-btn-filled" disabled={estimating}>
              {estimating
                ? "Estimating..."
                : quickLogMode === "manual"
                  ? "Add manually"
                  : "Estimate"}
            </button>
            {settings.enablePublicDatasets ? (
              <button
                type="button"
                className="m3-btn-outlined"
                disabled={estimating}
                onClick={() => {
                  setPublicSearchCandidate(null);
                  setPublicSearchOpen((prev) => !prev);
                }}
              >
                Search public database
              </button>
            ) : null}
          </div>
          <p className="muted-text">
            Use your device keyboard dictation or type freely. AI estimates are always reviewed
            before saving.
          </p>
        </form>

        {estimateError ? (
          <div className="m3-banner-error stack-sm" role="alert">
            <span>{estimateError}</span>
            {estimateNeedsSettings && onOpenSettings ? (
              <div>
                <button type="button" className="m3-btn-outlined" onClick={onOpenSettings}>
                  Open Settings
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {estimateEmptyNotice ? (
          <div className="m3-banner-warning stack-sm">
            <output>
              No meal or hydration items could be extracted from that description. Edit the text or
              add manually.
            </output>
            <div className="diary-meal-actions">
              <button
                type="button"
                className="m3-btn-outlined"
                onClick={() => {
                  setEstimateEmptyNotice(false);
                  openManualFormWithRawText(quickLogText);
                }}
              >
                Add manually
              </button>
              {settings.enablePublicDatasets ? (
                <button
                  type="button"
                  className="m3-btn-outlined"
                  onClick={() => {
                    setEstimateEmptyNotice(false);
                    setPublicSearchCandidate(null);
                    setPublicSearchOpen(true);
                  }}
                >
                  Search public database
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {publicSearchOpen && settings.enablePublicDatasets ? (
          publicSearchCandidate ? (
            <PublicFoodScaler
              idPrefix="diary-quick-public-scale"
              candidate={publicSearchCandidate}
              confirmLabel="Open in Preview & Confirm"
              onBack={() => setPublicSearchCandidate(null)}
              onApply={handleApplyPublicFoodToNewPreview}
            />
          ) : (
            <PublicFoodSearchPanel
              repository={repository}
              idPrefix="diary-quick-public-search"
              title="Search public database"
              actionLabel="Use in Preview"
              initialQuery={quickLogText.trim()}
              onSelectCandidate={(candidate) => setPublicSearchCandidate(candidate)}
              onClose={() => {
                setPublicSearchCandidate(null);
                setPublicSearchOpen(false);
              }}
              onUnauthorized={onUnauthorized}
              onOpenSettings={onOpenSettings}
            />
          )
        ) : null}

        {estimationPreview ? (
          <EstimationPreview
            preview={estimationPreview}
            repository={repository}
            enablePublicDatasets={settings.enablePublicDatasets}
            onUnauthorized={onUnauthorized}
            onOpenSettings={onOpenSettings}
            onApplyPublicFood={handleApplyPublicFoodToPreviewItem}
            onItemFieldChange={handlePreviewItemChange}
            onUnlinkAndRetryItem={handleUnlinkAndRetryItem}
            onHydrationChange={handlePreviewHydrationChange}
            onConfirm={handleConfirmPreview}
            onDiscard={() => setEstimationPreview(null)}
          />
        ) : null}

        {addOpen ? (
          <div className="m3-card-tonal stack-md">
            <h3 className="section-title">Add manual meal</h3>
            <MealForm
              idPrefix="add-meal"
              values={addValues}
              fieldErrors={addFieldErrors}
              submitError={addError}
              submitting={addSubmitting}
              submitLabel="Save meal"
              submittingLabel="Saving..."
              onChange={handleAddFieldChange}
              onSubmit={handleSubmitAdd}
              onCancel={handleCloseAddForm}
              onRetry={addCanRetry ? handleSubmitAdd : undefined}
            />
          </div>
        ) : null}

        {snapshot.meals.length === 0 ? (
          <p className="muted-text">No Meal Entries logged for {snapshot.date}.</p>
        ) : null}
      </section>

      {SLOT_ORDER.map((slotKey) => {
        const entries = groupedMeals.get(slotKey) ?? [];
        if (entries.length === 0) {
          return null;
        }
        const slotKcal = entries.reduce((sum, entry) => sum + entry.kcal, 0);
        const headingId = `diary-slot-${slotKey}`;
        return (
          <section key={slotKey} className="m3-card stack-sm" aria-labelledby={headingId}>
            <div className="row-between">
              <div className="stack-xs">
                <h3 id={headingId} className="section-title">
                  {SLOT_LABELS[slotKey]}
                </h3>
                <span className="muted-text">
                  {entries.length} {entries.length === 1 ? "entry" : "entries"}
                </span>
              </div>
              <strong className="diary-tabular">{slotKcal} kcal total</strong>
            </div>

            <ul className="diary-meal-list stack-sm">
              {entries.map((meal) => {
                const isEditing = editingMealId === meal.id && editValues !== null;
                const isSavingFood = savingFoodMealId === meal.id && saveFoodValues !== null;
                const isConfirmingDelete = confirmDeleteId === meal.id;
                const isDeleting = deletingMealId === meal.id;
                const itemDeleteError =
                  deleteError?.mealId === meal.id ? deleteError.message : null;
                const consistency = checkMacroCalorieConsistency(
                  meal.kcal,
                  meal.proteinG,
                  meal.carbsG,
                  meal.fatG,
                );
                const localTime = formatLocalTime(meal.loggedAt, settings.timezone);
                const provenanceLabel = NON_MANUAL_SOURCE_LABELS[meal.source];

                return (
                  <li key={meal.id} className="m3-card-tonal diary-meal-item stack-sm">
                    {isEditing ? (
                      <MealForm
                        idPrefix={`edit-meal-${meal.id}`}
                        values={editValues}
                        fieldErrors={editFieldErrors}
                        submitError={editError}
                        submitting={editSubmitting}
                        submitLabel="Save changes"
                        submittingLabel="Saving..."
                        onChange={handleEditFieldChange}
                        onSubmit={() => handleSubmitEdit(meal.id)}
                        onCancel={handleCancelEdit}
                        onRetry={editCanRetry ? () => handleSubmitEdit(meal.id) : undefined}
                      />
                    ) : (
                      <>
                        <div className="row-between">
                          <div className="stack-xs">
                            <strong>{meal.name}</strong>
                            <span className="muted-text diary-tabular">
                              P {roundMacroG(meal.proteinG)}g · C {roundMacroG(meal.carbsG)}g · F{" "}
                              {roundMacroG(meal.fatG)}g{localTime ? ` · ${localTime}` : ""}
                            </span>
                          </div>
                          <strong className="diary-tabular">{meal.kcal} kcal</strong>
                        </div>

                        {provenanceLabel ||
                        (meal.loggedAmount !== null && meal.loggedUnit !== null) ? (
                          <div className="diary-chip-row">
                            {provenanceLabel ? (
                              <span className="m3-chip">{provenanceLabel}</span>
                            ) : null}
                            {meal.loggedAmount !== null && meal.loggedUnit !== null ? (
                              <span className="m3-chip diary-tabular">
                                {meal.loggedAmount} {meal.loggedUnit}
                              </span>
                            ) : null}
                          </div>
                        ) : null}

                        {consistency.hasWarning ? (
                          <div className="diary-warning-row">
                            <span className="m3-chip m3-chip-warning">Macro check</span>
                            <span className="muted-text diary-tabular">
                              4-4-9 estimate: ~{consistency.expectedKcal} kcal (differs by{" "}
                              {consistency.deltaKcal} kcal)
                            </span>
                          </div>
                        ) : null}

                        {meal.assumption ? <p className="muted-text">{meal.assumption}</p> : null}

                        {itemDeleteError ? (
                          <div className="m3-banner-error stack-sm" role="alert">
                            <span>{itemDeleteError}</span>
                            <div>
                              <button
                                type="button"
                                className="m3-btn-outlined"
                                disabled={isDeleting}
                                onClick={() => {
                                  void handleConfirmDelete(meal);
                                }}
                              >
                                Retry
                              </button>
                            </div>
                          </div>
                        ) : null}

                        {isSavingFood ? (
                          <div className="m3-card stack-sm">
                            <h4 className="section-title">Save as Saved Food</h4>
                            <SavedFoodForm
                              idPrefix={`promote-meal-${meal.id}`}
                              values={saveFoodValues}
                              fieldErrors={saveFoodFieldErrors}
                              submitError={saveFoodError}
                              submitting={saveFoodSubmitting}
                              submitLabel="Save to library"
                              submittingLabel="Saving..."
                              onChange={handleSaveFoodFieldChange}
                              onSubmit={handleSubmitSaveAsFood}
                              onCancel={() => {
                                setSavingFoodMealId(null);
                                setSaveFoodValues(null);
                                setSaveFoodFieldErrors({});
                                setSaveFoodError(null);
                              }}
                            />
                          </div>
                        ) : null}

                        <div className="diary-meal-actions">
                          {isConfirmingDelete ? (
                            <>
                              <button
                                type="button"
                                className="m3-btn-outlined m3-btn-danger-outlined"
                                disabled={isDeleting}
                                onClick={() => {
                                  void handleConfirmDelete(meal);
                                }}
                              >
                                {isDeleting ? "Deleting..." : "Confirm delete"}
                              </button>
                              <button
                                type="button"
                                className="m3-btn-outlined"
                                disabled={isDeleting}
                                onClick={() => {
                                  setConfirmDeleteId(null);
                                  setDeleteError(null);
                                }}
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="m3-btn-outlined"
                                aria-label={`Edit ${meal.name}`}
                                onClick={() => handleStartEdit(meal)}
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                className="m3-btn-outlined"
                                aria-label={`Save ${meal.name} as Saved Food`}
                                disabled={isSavingFood}
                                onClick={() => handleStartSaveAsFood(meal)}
                              >
                                Save as Saved Food
                              </button>
                              <button
                                type="button"
                                className="m3-btn-outlined m3-btn-danger-outlined"
                                aria-label={`Delete ${meal.name}`}
                                onClick={() => {
                                  setConfirmDeleteId(meal.id);
                                  setDeleteError(null);
                                  setSavingFoodMealId(null);
                                  setSaveFoodValues(null);
                                }}
                              >
                                Delete
                              </button>
                            </>
                          )}
                        </div>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
