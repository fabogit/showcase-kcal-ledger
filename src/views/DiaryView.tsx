import { useEffect, useMemo, useRef, useState } from "react";
import {
  CreateMealRequestSchema,
  MEAL_FIELDS,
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
import { compareHydrationEntries, type HydrationEntry } from "../../shared/hydration.ts";
import {
  checkMacroCalorieConsistency,
  computeDailySummary,
  formatLocalTime,
  getDefaultMealSlotForTime,
  getLocalDateString,
  isValidIsoDate,
  roundMacroG,
  shiftIsoDate,
} from "../../shared/nutrition.ts";
import {
  SAVED_FOOD_FIELDS,
  type SavedFoodField,
  type SavedFoodFieldErrors,
} from "../../shared/savedFoods.ts";
import { ApiError } from "../data/apiError.ts";
import type { DataRepository } from "../data/repository.ts";
import {
  HydrationCard,
  type FailedQuickAddState,
  type PendingQuickAddState,
} from "./HydrationCard.tsx";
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

export interface DiaryViewProps {
  repository: DataRepository;
  onUnauthorized?: () => void;
  initialDate?: string;
  onConsumeInitialDate?: () => void;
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

  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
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
