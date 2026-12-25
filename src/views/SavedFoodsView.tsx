import { useEffect, useMemo, useRef, useState } from "react";
import {
  CreateMealRequestSchema,
  extractMealFieldErrors,
  normalizeCreateMealPayload,
  type MealSlot,
} from "../../shared/diary.ts";
import {
  checkMacroCalorieConsistency,
  getDefaultMealSlotForTime,
  getLocalDateString,
  isValidIsoDate,
  resolveServingMultiplierAmount,
  roundMacroG,
  scaleSavedFoodNutrition,
} from "../../shared/nutrition.ts";
import {
  SAVED_FOOD_FIELDS,
  type SavedFoodField,
  type SavedFoodFieldErrors,
  type SavedFoodListItem,
} from "../../shared/savedFoods.ts";
import { ApiError } from "../data/apiError.ts";
import type { DataRepository } from "../data/repository.ts";
import { parseStrictNumber } from "./numberParsing.ts";
import {
  SavedFoodForm,
  createEmptySavedFoodForm,
  parseSavedFoodFormValues,
  savedFoodToFormValues,
  type SavedFoodFormValues,
} from "./SavedFoodForm.tsx";

export interface SavedFoodsViewProps {
  repository: DataRepository;
  onUnauthorized?: () => void;
  onOpenDiary?: (targetDate: string) => void;
}

type LogScaleMode = "amount" | "serving";

interface LogState {
  foodId: string;
  mode: LogScaleMode;
  quantity: string;
  entryDate: string;
  mealSlot: MealSlot | "";
  submitting: boolean;
  error: string | null;
  canRetry: boolean;
}

const SAVED_FOOD_FIELD_SET: ReadonlySet<string> = new Set<string>(SAVED_FOOD_FIELDS);
const SEARCH_DEBOUNCE_MS = 200;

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

function buildServingAssumption(
  food: SavedFoodListItem,
  servingCount: number,
  resolvedAmount: number,
): string {
  const countLabel = String(servingCount);
  if (food.defaultServingLabel) {
    return `${countLabel} × ${food.defaultServingLabel} (${resolvedAmount} ${food.referenceUnit})`;
  }
  const unitWord = servingCount === 1 ? "serving" : "servings";
  return `${countLabel} ${unitWord} (${resolvedAmount} ${food.referenceUnit})`;
}

export function SavedFoodsView({ repository, onUnauthorized, onOpenDiary }: SavedFoodsViewProps) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [items, setItems] = useState<SavedFoodListItem[]>([]);
  const [ownerTimeZone, setOwnerTimeZone] = useState("UTC");
  const [initAttempt, setInitAttempt] = useState(0);

  const [searchInput, setSearchInput] = useState("");
  const [activeQuery, setActiveQuery] = useState("");

  const [statusBanner, setStatusBanner] = useState<{
    message: string;
    targetDate?: string;
  } | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [createValues, setCreateValues] = useState<SavedFoodFormValues>(createEmptySavedFoodForm);
  const [createFieldErrors, setCreateFieldErrors] = useState<SavedFoodFieldErrors>({});
  const [createError, setCreateError] = useState<string | null>(null);
  const [createSubmitting, setCreateSubmitting] = useState(false);

  const [editingFoodId, setEditingFoodId] = useState<string | null>(null);
  const [editValues, setEditValues] = useState<SavedFoodFormValues | null>(null);
  const [editFieldErrors, setEditFieldErrors] = useState<SavedFoodFieldErrors>({});
  const [editError, setEditError] = useState<string | null>(null);
  const [editSubmitting, setEditSubmitting] = useState(false);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingFoodId, setDeletingFoodId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<{ foodId: string; message: string } | null>(null);

  const [logState, setLogState] = useState<LogState | null>(null);
  const pendingLogRequestIdRef = useRef<string | null>(null);

  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const initializedRef = useRef(false);
  const activeQueryRef = useRef("");

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  function reconcileInlinePanels(nextItems: SavedFoodListItem[]) {
    const visibleIds = new Set(nextItems.map((item) => item.id));
    setEditingFoodId((prev) => {
      if (prev && !visibleIds.has(prev)) {
        setEditValues(null);
        setEditFieldErrors({});
        setEditError(null);
        return null;
      }
      return prev;
    });
    setConfirmDeleteId((prev) => (prev && !visibleIds.has(prev) ? null : prev));
    setLogState((prev) => {
      if (prev && !visibleIds.has(prev.foodId)) {
        pendingLogRequestIdRef.current = null;
        return null;
      }
      return prev;
    });
  }

  // Coordinated initial load: if EITHER getSavedFoods() or getSettings() fails, surface Retry.
  useEffect(() => {
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    let active = true;

    Promise.all([repository.getSavedFoods(), repository.getSettings()])
      .then(([loadedItems, settings]) => {
        if (!active || requestSeqRef.current !== seq) {
          return;
        }
        initializedRef.current = true;
        activeQueryRef.current = "";
        setItems(loadedItems);
        setOwnerTimeZone(settings.timezone);
        setLoadError(null);
        setSearchError(null);
        setLoading(false);
        reconcileInlinePanels(loadedItems);
      })
      .catch((error: unknown) => {
        if (!active || requestSeqRef.current !== seq) {
          return;
        }
        if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
          onUnauthorized();
          return;
        }
        setLoadError("Unable to load Saved Foods. Check your connection and retry.");
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [repository, initAttempt, onUnauthorized]);

  // Debounced search fetch after initial load succeeds.
  useEffect(() => {
    if (!initializedRef.current) {
      return;
    }
    const timer = setTimeout(() => {
      const trimmed = searchInput.trim();
      if (trimmed === activeQueryRef.current) {
        return;
      }
      activeQueryRef.current = trimmed;
      setActiveQuery(trimmed);

      const seq = requestSeqRef.current + 1;
      requestSeqRef.current = seq;
      repository
        .getSavedFoods(trimmed || undefined)
        .then((nextItems) => {
          if (!mountedRef.current || requestSeqRef.current !== seq) {
            return;
          }
          setItems(nextItems);
          setSearchError(null);
          reconcileInlinePanels(nextItems);
        })
        .catch((error: unknown) => {
          if (!mountedRef.current || requestSeqRef.current !== seq) {
            return;
          }
          if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
            onUnauthorized();
            return;
          }
          setSearchError("Unable to search Saved Foods. Check your connection and retry.");
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [searchInput, repository, onUnauthorized]);

  async function refreshList(queryOverride?: string): Promise<void> {
    const queryToUse = queryOverride !== undefined ? queryOverride : activeQueryRef.current;
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    try {
      const nextItems = await repository.getSavedFoods(queryToUse || undefined);
      if (!mountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      setItems(nextItems);
      setSearchError(null);
      reconcileInlinePanels(nextItems);
    } catch (error: unknown) {
      if (!mountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
        onUnauthorized();
        return;
      }
      setSearchError("Unable to refresh Saved Foods. Check your connection and retry.");
    }
  }

  function handleRetryInitialLoad() {
    setLoading(true);
    setLoadError(null);
    setInitAttempt((prev) => prev + 1);
  }

  function handleClearSearch() {
    setSearchInput("");
    if (activeQueryRef.current !== "") {
      activeQueryRef.current = "";
      setActiveQuery("");
      void refreshList("");
    }
  }

  function handleOpenCreate() {
    setCreateValues(createEmptySavedFoodForm());
    setCreateFieldErrors({});
    setCreateError(null);
    setCreateOpen(true);
    setStatusBanner(null);
  }

  function handleCreateChange<K extends keyof SavedFoodFormValues>(
    field: K,
    value: SavedFoodFormValues[K],
  ) {
    setCreateValues((prev) => ({ ...prev, [field]: value }));
    setCreateError(null);
    if (field in createFieldErrors) {
      setCreateFieldErrors((prev) => {
        const next = { ...prev };
        delete next[field as SavedFoodField];
        return next;
      });
    }
  }

  async function handleSubmitCreate(): Promise<void> {
    if (createSubmitting) {
      return;
    }
    const parsed = parseSavedFoodFormValues(createValues);
    if (!parsed.payload) {
      setCreateFieldErrors(parsed.errors);
      setCreateError(parsed.summaryError ?? null);
      return;
    }

    setCreateFieldErrors({});
    setCreateError(null);
    setCreateSubmitting(true);
    try {
      const created = await repository.createSavedFood(parsed.payload);
      if (!mountedRef.current) {
        return;
      }
      setCreateOpen(false);
      setStatusBanner({ message: `Saved "${created.name}" to Saved Foods.` });
      await refreshList();
    } catch (error: unknown) {
      if (!mountedRef.current) {
        return;
      }
      if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
        onUnauthorized();
        return;
      }
      if (error instanceof ApiError && (error.status === 400 || error.status === 409)) {
        setCreateFieldErrors(mapServerSavedFoodFieldErrors(error));
        setCreateError(error.message);
      } else {
        setCreateError("Unable to save food. Check your connection and retry.");
      }
    } finally {
      if (mountedRef.current) {
        setCreateSubmitting(false);
      }
    }
  }

  function handleStartEdit(food: SavedFoodListItem) {
    setEditingFoodId(food.id);
    setEditValues(savedFoodToFormValues(food));
    setEditFieldErrors({});
    setEditError(null);
    setConfirmDeleteId(null);
    setDeleteError(null);
    setLogState(null);
    pendingLogRequestIdRef.current = null;
  }

  function handleEditChange<K extends keyof SavedFoodFormValues>(
    field: K,
    value: SavedFoodFormValues[K],
  ) {
    setEditValues((prev) => (prev ? { ...prev, [field]: value } : prev));
    setEditError(null);
    if (field in editFieldErrors) {
      setEditFieldErrors((prev) => {
        const next = { ...prev };
        delete next[field as SavedFoodField];
        return next;
      });
    }
  }

  async function handleSubmitEdit(foodId: string): Promise<void> {
    if (!editValues || editSubmitting) {
      return;
    }
    const parsed = parseSavedFoodFormValues(editValues);
    if (!parsed.payload) {
      setEditFieldErrors(parsed.errors);
      setEditError(parsed.summaryError ?? null);
      return;
    }

    setEditFieldErrors({});
    setEditError(null);
    setEditSubmitting(true);
    try {
      const updated = await repository.updateSavedFood(foodId, parsed.payload);
      if (!mountedRef.current) {
        return;
      }
      setEditingFoodId(null);
      setEditValues(null);
      setStatusBanner({ message: `Updated "${updated.name}".` });
      await refreshList();
    } catch (error: unknown) {
      if (!mountedRef.current) {
        return;
      }
      if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
        onUnauthorized();
        return;
      }
      if (error instanceof ApiError && (error.status === 400 || error.status === 409)) {
        setEditFieldErrors(mapServerSavedFoodFieldErrors(error));
        setEditError(error.message);
      } else {
        setEditError("Unable to update Saved Food. Check your connection and retry.");
      }
    } finally {
      if (mountedRef.current) {
        setEditSubmitting(false);
      }
    }
  }

  async function handleConfirmDelete(food: SavedFoodListItem): Promise<void> {
    if (deletingFoodId) {
      return;
    }
    setDeletingFoodId(food.id);
    setDeleteError(null);
    try {
      await repository.deleteSavedFood(food.id);
      if (!mountedRef.current) {
        return;
      }
      setConfirmDeleteId(null);
      setStatusBanner({ message: `Deleted "${food.name}".` });
      await refreshList();
    } catch (error: unknown) {
      if (!mountedRef.current) {
        return;
      }
      if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
        onUnauthorized();
        return;
      }
      setDeleteError({
        foodId: food.id,
        message: "Unable to delete Saved Food. Check your connection and retry.",
      });
    } finally {
      if (mountedRef.current) {
        setDeletingFoodId(null);
      }
    }
  }

  function handleOpenLogPanel(food: SavedFoodListItem) {
    const now = new Date();
    const defaultMode: LogScaleMode = food.defaultServingAmount !== null ? "serving" : "amount";
    pendingLogRequestIdRef.current = crypto.randomUUID();
    setLogState({
      foodId: food.id,
      mode: defaultMode,
      quantity: defaultMode === "serving" ? "1" : String(food.referenceAmount),
      entryDate: getLocalDateString(now, ownerTimeZone),
      mealSlot: getDefaultMealSlotForTime(now, ownerTimeZone),
      submitting: false,
      error: null,
      canRetry: false,
    });
    setEditingFoodId(null);
    setEditValues(null);
    setConfirmDeleteId(null);
    setDeleteError(null);
    setStatusBanner(null);
  }

  function updateLogState(patch: Partial<LogState>, rotateKey: boolean) {
    if (rotateKey) {
      pendingLogRequestIdRef.current = crypto.randomUUID();
    }
    setLogState((prev) => (prev ? { ...prev, ...patch } : prev));
  }

  const activeLogFood = useMemo(
    () => (logState ? (items.find((item) => item.id === logState.foodId) ?? null) : null),
    [items, logState],
  );

  const logPreview = useMemo(() => {
    if (!logState || !activeLogFood) {
      return null;
    }
    const parsedQty = parseStrictNumber(
      logState.quantity,
      logState.mode === "serving" ? "Serving count" : "Amount",
      "1",
    );
    if (parsedQty.error || parsedQty.value === undefined) {
      return { error: parsedQty.error ?? "Enter a positive quantity." };
    }
    if (parsedQty.value <= 0) {
      return { error: "Quantity must be greater than 0." };
    }

    let resolvedAmount: number;
    let assumption: string | null = null;
    if (logState.mode === "serving" && activeLogFood.defaultServingAmount !== null) {
      resolvedAmount = resolveServingMultiplierAmount(
        parsedQty.value,
        activeLogFood.defaultServingAmount,
      );
      assumption = buildServingAssumption(activeLogFood, parsedQty.value, resolvedAmount);
    } else {
      resolvedAmount = parsedQty.value;
    }

    try {
      const scaled = scaleSavedFoodNutrition(activeLogFood, resolvedAmount);
      const consistency = checkMacroCalorieConsistency(
        scaled.kcal,
        scaled.proteinG,
        scaled.carbsG,
        scaled.fatG,
      );
      return { scaled, consistency, assumption };
    } catch (error: unknown) {
      return {
        error: error instanceof Error ? error.message : "Unable to calculate scaled portion.",
      };
    }
  }, [activeLogFood, logState]);

  async function handleSubmitLog(food: SavedFoodListItem): Promise<void> {
    if (!logState || logState.submitting || !logPreview || "error" in logPreview) {
      return;
    }
    if (!isValidIsoDate(logState.entryDate)) {
      updateLogState({ error: "Enter a valid calendar date in YYYY-MM-DD format." }, false);
      return;
    }

    const clientRequestId = pendingLogRequestIdRef.current ?? crypto.randomUUID();
    pendingLogRequestIdRef.current = clientRequestId;

    const validated = CreateMealRequestSchema.safeParse({
      clientRequestId,
      entryDate: logState.entryDate,
      mealSlot: logState.mealSlot === "" ? null : logState.mealSlot,
      name: food.name,
      kcal: logPreview.scaled.kcal,
      proteinG: logPreview.scaled.proteinG,
      carbsG: logPreview.scaled.carbsG,
      fatG: logPreview.scaled.fatG,
      source: "saved_food",
      savedFoodId: food.id,
      loggedAmount: logPreview.scaled.loggedAmount,
      loggedUnit: food.referenceUnit,
      assumption: logPreview.assumption,
    });

    if (!validated.success) {
      const formatted = extractMealFieldErrors(validated.error);
      updateLogState({ error: formatted.error, canRetry: false }, false);
      return;
    }

    updateLogState({ submitting: true, error: null, canRetry: false }, false);
    try {
      const created = await repository.createMeal(normalizeCreateMealPayload(validated.data));
      if (!mountedRef.current) {
        return;
      }
      pendingLogRequestIdRef.current = null;
      setLogState(null);
      setStatusBanner({
        message: `Logged "${created.name}" (${logPreview.scaled.loggedAmount} ${food.referenceUnit}) to ${created.entryDate}.`,
        targetDate: created.entryDate,
      });
      await refreshList();
    } catch (error: unknown) {
      if (!mountedRef.current) {
        return;
      }
      if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
        onUnauthorized();
        return;
      }
      if (error instanceof ApiError && error.status === 400) {
        updateLogState({ submitting: false, error: error.message, canRetry: false }, false);
      } else {
        // Keep pendingLogRequestIdRef intact so Retry replays the exact same idempotency key.
        updateLogState(
          {
            submitting: false,
            error: "Unable to log Saved Food. Check your connection and retry.",
            canRetry: true,
          },
          false,
        );
      }
    }
  }

  if (loading) {
    return (
      <section className="m3-card" aria-busy="true">
        <output className="muted-text">Loading Saved Foods...</output>
      </section>
    );
  }

  if (loadError) {
    return (
      <section className="m3-card stack-md" aria-labelledby="saved-foods-error-heading">
        <h2 id="saved-foods-error-heading" className="section-title">
          Saved Foods
        </h2>
        <div className="m3-banner-error stack-sm" role="alert">
          <span>{loadError}</span>
          <div>
            <button type="button" className="m3-btn-outlined" onClick={handleRetryInitialLoad}>
              Retry
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <div className="stack-md">
      {statusBanner ? (
        <div className="m3-banner-success diary-status-banner">
          <output>{statusBanner.message}</output>
          {statusBanner.targetDate && onOpenDiary ? (
            <button
              type="button"
              className="m3-btn-outlined"
              onClick={() => onOpenDiary(statusBanner.targetDate as string)}
            >
              Open Diary
            </button>
          ) : null}
        </div>
      ) : null}

      <section className="m3-card stack-md" aria-labelledby="saved-foods-heading">
        <div className="row-between">
          <div className="stack-xs">
            <h2 id="saved-foods-heading" className="section-title">
              Saved Foods
            </h2>
            <span className="muted-text">
              {items.length} {items.length === 1 ? "template" : "templates"} · {ownerTimeZone}
            </span>
          </div>
          {!createOpen ? (
            <button type="button" className="m3-btn-filled" onClick={handleOpenCreate}>
              + New Saved Food
            </button>
          ) : null}
        </div>

        <div className="stack-sm">
          <label htmlFor="saved-foods-search" className="field-label">
            Search Saved Foods
          </label>
          <div className="m3-field-group">
            <input
              id="saved-foods-search"
              type="search"
              placeholder="Search by name..."
              className="m3-input"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
            />
            {searchInput ? (
              <button type="button" className="m3-btn-outlined" onClick={handleClearSearch}>
                Clear
              </button>
            ) : null}
          </div>
        </div>

        {searchError ? (
          <div className="m3-banner-error stack-sm" role="alert">
            <span>{searchError}</span>
            <div>
              <button
                type="button"
                className="m3-btn-outlined"
                onClick={() => {
                  void refreshList(searchInput.trim());
                }}
              >
                Retry
              </button>
            </div>
          </div>
        ) : null}

        {createOpen ? (
          <div className="m3-card-tonal stack-md">
            <h3 className="section-title">New Saved Food</h3>
            <SavedFoodForm
              idPrefix="create-saved-food"
              values={createValues}
              fieldErrors={createFieldErrors}
              submitError={createError}
              submitting={createSubmitting}
              submitLabel="Save food"
              submittingLabel="Saving..."
              onChange={handleCreateChange}
              onSubmit={handleSubmitCreate}
              onCancel={() => {
                setCreateOpen(false);
                setCreateFieldErrors({});
                setCreateError(null);
              }}
            />
          </div>
        ) : null}

        {items.length === 0 ? (
          <p className="muted-text">
            {activeQuery
              ? `No Saved Foods match "${activeQuery}".`
              : "No Saved Foods yet. Create one or save a Meal Entry from your Diary."}
          </p>
        ) : null}
      </section>

      {items.length > 0 ? (
        <ul className="saved-foods-list stack-sm">
          {items.map((food) => {
            const isEditing = editingFoodId === food.id && editValues !== null;
            const isConfirmingDelete = confirmDeleteId === food.id;
            const isDeleting = deletingFoodId === food.id;
            const isLogging = logState?.foodId === food.id;
            const itemDeleteError = deleteError?.foodId === food.id ? deleteError.message : null;

            return (
              <li key={food.id} className="m3-card stack-sm">
                {isEditing ? (
                  <SavedFoodForm
                    idPrefix={`edit-saved-food-${food.id}`}
                    values={editValues}
                    fieldErrors={editFieldErrors}
                    submitError={editError}
                    submitting={editSubmitting}
                    submitLabel="Save changes"
                    submittingLabel="Saving..."
                    onChange={handleEditChange}
                    onSubmit={() => handleSubmitEdit(food.id)}
                    onCancel={() => {
                      setEditingFoodId(null);
                      setEditValues(null);
                      setEditFieldErrors({});
                      setEditError(null);
                    }}
                  />
                ) : (
                  <>
                    <div className="row-between">
                      <div className="stack-xs">
                        <strong>{food.name}</strong>
                        <span className="muted-text diary-tabular">
                          P {roundMacroG(food.proteinG)}g · C {roundMacroG(food.carbsG)}g · F{" "}
                          {roundMacroG(food.fatG)}g
                        </span>
                      </div>
                      <strong className="diary-tabular">
                        {food.kcal} kcal / {food.referenceAmount} {food.referenceUnit}
                      </strong>
                    </div>

                    <div className="diary-chip-row">
                      {food.defaultServingAmount !== null ? (
                        <span className="m3-chip">
                          1 {food.defaultServingLabel ?? "serving"} = {food.defaultServingAmount}{" "}
                          {food.referenceUnit}
                        </span>
                      ) : food.defaultServingLabel ? (
                        <span className="m3-chip">{food.defaultServingLabel}</span>
                      ) : null}
                      {food.usageCount > 0 ? (
                        <span className="m3-chip diary-tabular">
                          Logged {food.usageCount} {food.usageCount === 1 ? "time" : "times"}
                        </span>
                      ) : null}
                    </div>

                    {isLogging && logState ? (
                      <div className="m3-card-tonal stack-md">
                        <h3 className="section-title">Log {food.name} to Diary</h3>

                        {food.defaultServingAmount !== null ? (
                          <div className="saved-food-mode-toggle">
                            <button
                              type="button"
                              className={
                                logState.mode === "serving" ? "m3-btn-tonal" : "m3-btn-outlined"
                              }
                              aria-pressed={logState.mode === "serving"}
                              disabled={logState.submitting}
                              onClick={() =>
                                updateLogState(
                                  { mode: "serving", quantity: "1", error: null, canRetry: false },
                                  true,
                                )
                              }
                            >
                              Default serving ({food.defaultServingLabel ?? "serving"} ×{" "}
                              {food.defaultServingAmount} {food.referenceUnit})
                            </button>
                            <button
                              type="button"
                              className={
                                logState.mode === "amount" ? "m3-btn-tonal" : "m3-btn-outlined"
                              }
                              aria-pressed={logState.mode === "amount"}
                              disabled={logState.submitting}
                              onClick={() =>
                                updateLogState(
                                  {
                                    mode: "amount",
                                    quantity: String(food.referenceAmount),
                                    error: null,
                                    canRetry: false,
                                  },
                                  true,
                                )
                              }
                            >
                              Amount ({food.referenceUnit})
                            </button>
                          </div>
                        ) : null}

                        <div className="form-grid-macros">
                          <div className="stack-sm">
                            <label htmlFor={`log-qty-${food.id}`} className="field-label">
                              {logState.mode === "serving"
                                ? `Servings (${food.defaultServingLabel ?? "serving"})`
                                : `Amount (${food.referenceUnit})`}
                            </label>
                            <input
                              id={`log-qty-${food.id}`}
                              type="text"
                              inputMode="decimal"
                              className="m3-input"
                              value={logState.quantity}
                              disabled={logState.submitting}
                              onChange={(event) =>
                                updateLogState(
                                  { quantity: event.target.value, error: null, canRetry: false },
                                  true,
                                )
                              }
                            />
                          </div>

                          <div className="stack-sm">
                            <label htmlFor={`log-date-${food.id}`} className="field-label">
                              Diary date
                            </label>
                            <input
                              id={`log-date-${food.id}`}
                              type="date"
                              className="m3-input m3-select"
                              value={logState.entryDate}
                              disabled={logState.submitting}
                              onChange={(event) =>
                                updateLogState(
                                  { entryDate: event.target.value, error: null, canRetry: false },
                                  true,
                                )
                              }
                            />
                          </div>

                          <div className="stack-sm">
                            <label htmlFor={`log-slot-${food.id}`} className="field-label">
                              Meal slot
                            </label>
                            <select
                              id={`log-slot-${food.id}`}
                              className="m3-input m3-select"
                              value={logState.mealSlot}
                              disabled={logState.submitting}
                              onChange={(event) =>
                                updateLogState(
                                  {
                                    mealSlot: event.target.value as MealSlot | "",
                                    error: null,
                                    canRetry: false,
                                  },
                                  true,
                                )
                              }
                            >
                              <option value="breakfast">Breakfast</option>
                              <option value="lunch">Lunch</option>
                              <option value="dinner">Dinner</option>
                              <option value="snack">Snack</option>
                              <option value="">Uncategorized</option>
                            </select>
                          </div>
                        </div>

                        {logPreview && !("error" in logPreview) ? (
                          <div className="stack-sm">
                            <div className="row-between">
                              <span className="muted-text diary-tabular">
                                Resolved: {logPreview.scaled.loggedAmount} {food.referenceUnit} · P{" "}
                                {logPreview.scaled.proteinG}g · C {logPreview.scaled.carbsG}g · F{" "}
                                {logPreview.scaled.fatG}g
                              </span>
                              <strong className="diary-tabular">
                                {logPreview.scaled.kcal} kcal
                              </strong>
                            </div>
                            {logPreview.assumption ? (
                              <span className="muted-text">{logPreview.assumption}</span>
                            ) : null}
                            {logPreview.consistency.hasWarning ? (
                              <output className="m3-banner-warning">
                                Macro Consistency Warning: 4-4-9 estimate is ~
                                {logPreview.consistency.expectedKcal} kcal (differs by{" "}
                                {logPreview.consistency.deltaKcal} kcal). You can still log this
                                meal.
                              </output>
                            ) : null}
                          </div>
                        ) : logPreview ? (
                          <span className="field-error" role="alert">
                            {logPreview.error}
                          </span>
                        ) : null}

                        {logState.error ? (
                          <div className="m3-banner-error stack-sm" role="alert">
                            <span>{logState.error}</span>
                            {logState.canRetry ? (
                              <div>
                                <button
                                  type="button"
                                  className="m3-btn-outlined"
                                  disabled={logState.submitting}
                                  onClick={() => {
                                    void handleSubmitLog(food);
                                  }}
                                >
                                  Retry
                                </button>
                              </div>
                            ) : null}
                          </div>
                        ) : null}

                        <div className="diary-meal-actions">
                          <button
                            type="button"
                            className="m3-btn-filled"
                            disabled={logState.submitting || !logPreview || "error" in logPreview}
                            onClick={() => {
                              void handleSubmitLog(food);
                            }}
                          >
                            {logState.submitting ? "Logging..." : "Confirm log"}
                          </button>
                          <button
                            type="button"
                            className="m3-btn-outlined"
                            disabled={logState.submitting}
                            onClick={() => {
                              pendingLogRequestIdRef.current = null;
                              setLogState(null);
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {itemDeleteError ? (
                      <div className="m3-banner-error stack-sm" role="alert">
                        <span>{itemDeleteError}</span>
                        <div>
                          <button
                            type="button"
                            className="m3-btn-outlined"
                            disabled={isDeleting}
                            onClick={() => {
                              void handleConfirmDelete(food);
                            }}
                          >
                            Retry
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {isConfirmingDelete ? (
                      <div className="m3-card-tonal stack-sm">
                        <p className="muted-text">
                          Deleting this Saved Food will not alter previously logged Meal Entries.
                        </p>
                        <div className="diary-meal-actions">
                          <button
                            type="button"
                            className="m3-btn-outlined m3-btn-danger-outlined"
                            disabled={isDeleting}
                            onClick={() => {
                              void handleConfirmDelete(food);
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
                        </div>
                      </div>
                    ) : !isLogging ? (
                      <div className="diary-meal-actions">
                        <button
                          type="button"
                          className="m3-btn-tonal"
                          aria-label={`Log ${food.name} to Diary`}
                          onClick={() => handleOpenLogPanel(food)}
                        >
                          Log to Diary
                        </button>
                        <button
                          type="button"
                          className="m3-btn-outlined"
                          aria-label={`Edit ${food.name}`}
                          onClick={() => handleStartEdit(food)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="m3-btn-outlined m3-btn-danger-outlined"
                          aria-label={`Delete ${food.name}`}
                          onClick={() => {
                            setConfirmDeleteId(food.id);
                            setDeleteError(null);
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    ) : null}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
