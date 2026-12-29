import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CreateMealRequestSchema,
  MEAL_KCAL_MAX,
  MEAL_MACRO_MAX,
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
  SAVED_FOOD_AMOUNT_MAX,
  SAVED_FOOD_FIELDS,
  SAVED_FOOD_SEARCH_MAX,
  type SavedFoodField,
  type SavedFoodFieldErrors,
  type SavedFoodListItem,
} from "../../shared/savedFoods.ts";
import type { PublicFoodCandidate } from "../../shared/publicFoods.ts";
import { ApiError } from "../data/apiError.ts";
import type { DataRepository } from "../data/repository.ts";
import { parseStrictNumber } from "./numberParsing.ts";
import { PublicFoodSearchPanel } from "./PublicFoodSearchPanel.tsx";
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
  onOpenSettings?: () => void;
}

type LogScaleMode = "amount" | "serving";

interface EditState {
  foodId: string;
  values: SavedFoodFormValues;
  fieldErrors: SavedFoodFieldErrors;
  error: string | null;
  submitting: boolean;
}

interface LogState {
  foodId: string;
  clientRequestId: string;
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

function candidateToSavedFoodFormValues(candidate: PublicFoodCandidate): SavedFoodFormValues {
  const hasValidServingAmount =
    candidate.defaultServingAmount !== null && candidate.defaultServingAmount > 0;
  return {
    name: candidate.name,
    referenceAmount: "100",
    referenceUnit: candidate.referenceUnit,
    defaultServingAmount: hasValidServingAmount ? String(candidate.defaultServingAmount) : "",
    defaultServingLabel:
      hasValidServingAmount && candidate.defaultServingLabel ? candidate.defaultServingLabel : "",
    kcal: String(candidate.kcal),
    proteinG: String(candidate.proteinG),
    carbsG: String(candidate.carbsG),
    fatG: String(candidate.fatG),
  };
}

export function SavedFoodsView({
  repository,
  onUnauthorized,
  onOpenDiary,
  onOpenSettings,
}: SavedFoodsViewProps) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [items, setItems] = useState<SavedFoodListItem[]>([]);
  const [ownerTimeZone, setOwnerTimeZone] = useState("UTC");
  const [enablePublicDatasets, setEnablePublicDatasets] = useState(false);
  const [publicImportOpen, setPublicImportOpen] = useState(false);
  const [importSourceLabel, setImportSourceLabel] = useState<string | null>(null);
  const [initAttempt, setInitAttempt] = useState(0);
  const importButtonRef = useRef<HTMLButtonElement | null>(null);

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

  const [editState, setEditState] = useState<EditState | null>(null);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingFoodId, setDeletingFoodId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<{ foodId: string; message: string } | null>(null);

  const [logState, setLogState] = useState<LogState | null>(null);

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

  const reconcileInlinePanels = useCallback((nextItems: SavedFoodListItem[]) => {
    const visibleIds = new Set(nextItems.map((item) => item.id));
    setEditState((prev) => (prev && !visibleIds.has(prev.foodId) ? null : prev));
    setConfirmDeleteId((prev) => (prev && !visibleIds.has(prev) ? null : prev));
    setDeleteError((prev) => (prev && !visibleIds.has(prev.foodId) ? null : prev));
    setLogState((prev) => (prev && !visibleIds.has(prev.foodId) ? null : prev));
  }, []);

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
        setActiveQuery("");
        setItems(loadedItems);
        setOwnerTimeZone(settings.timezone);
        setEnablePublicDatasets(settings.enablePublicDatasets);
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
  }, [repository, initAttempt, onUnauthorized, reconcileInlinePanels]);

  // Debounced search fetch after initial load succeeds; activeQuery updates ONLY after success.
  useEffect(() => {
    if (!initializedRef.current) {
      return;
    }
    const timer = setTimeout(() => {
      const trimmed = searchInput.trim();
      if (trimmed === activeQueryRef.current) {
        return;
      }

      const seq = requestSeqRef.current + 1;
      requestSeqRef.current = seq;
      repository
        .getSavedFoods(trimmed || undefined)
        .then((nextItems) => {
          if (!mountedRef.current || requestSeqRef.current !== seq) {
            return;
          }
          activeQueryRef.current = trimmed;
          setActiveQuery(trimmed);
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
          if (error instanceof ApiError && error.status === 400) {
            setSearchError(error.message);
          } else {
            setSearchError("Unable to search Saved Foods. Check your connection and retry.");
          }
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [searchInput, repository, onUnauthorized, reconcileInlinePanels]);

  async function refreshList(queryOverride?: string): Promise<void> {
    const queryToUse = queryOverride !== undefined ? queryOverride : activeQueryRef.current;
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    try {
      const nextItems = await repository.getSavedFoods(queryToUse || undefined);
      if (!mountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      activeQueryRef.current = queryToUse;
      setActiveQuery(queryToUse);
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
      if (error instanceof ApiError && error.status === 400) {
        setSearchError(error.message);
      } else {
        setSearchError("Unable to refresh Saved Foods. Check your connection and retry.");
      }
    }
  }

  function handleRetryInitialLoad() {
    setLoading(true);
    setLoadError(null);
    setInitAttempt((prev) => prev + 1);
  }

  function handleClearSearch() {
    setSearchInput("");
    if (activeQueryRef.current !== "" || searchError !== null) {
      void refreshList("");
    }
  }

  function handleOpenCreate() {
    setCreateValues(createEmptySavedFoodForm());
    setCreateFieldErrors({});
    setCreateError(null);
    setImportSourceLabel(null);
    setPublicImportOpen(false);
    setCreateOpen(true);
    setStatusBanner(null);
  }

  function handleSelectPublicCandidate(candidate: PublicFoodCandidate) {
    setCreateValues(candidateToSavedFoodFormValues(candidate));
    setCreateFieldErrors({});
    setCreateError(null);
    setImportSourceLabel(
      `${candidate.provider === "open_food_facts" ? "Open Food Facts" : "USDA FoodData Central"} #${candidate.externalId}`,
    );
    setPublicImportOpen(false);
    setCreateOpen(true);
    setStatusBanner(null);
  }

  function handleClosePublicImport() {
    setPublicImportOpen(false);
    importButtonRef.current?.focus();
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
      setImportSourceLabel(null);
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
        const mapped = mapServerSavedFoodFieldErrors(error);
        setCreateFieldErrors(mapped);
        setCreateError(Object.keys(mapped).length > 0 ? null : error.message);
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
    setEditState({
      foodId: food.id,
      values: savedFoodToFormValues(food),
      fieldErrors: {},
      error: null,
      submitting: false,
    });
    setConfirmDeleteId(null);
    setDeleteError(null);
    setLogState(null);
  }

  function handleEditChange<K extends keyof SavedFoodFormValues>(
    field: K,
    value: SavedFoodFormValues[K],
  ) {
    setEditState((prev) => {
      if (!prev) {
        return prev;
      }
      const nextErrors = { ...prev.fieldErrors };
      delete nextErrors[field as SavedFoodField];
      return {
        ...prev,
        values: { ...prev.values, [field]: value },
        fieldErrors: nextErrors,
        error: null,
      };
    });
  }

  async function handleSubmitEdit(foodId: string): Promise<void> {
    if (!editState || editState.foodId !== foodId || editState.submitting) {
      return;
    }
    const parsed = parseSavedFoodFormValues(editState.values);
    if (!parsed.payload) {
      setEditState((prev) =>
        prev && prev.foodId === foodId
          ? { ...prev, fieldErrors: parsed.errors, error: parsed.summaryError ?? null }
          : prev,
      );
      return;
    }

    setEditState((prev) =>
      prev && prev.foodId === foodId
        ? { ...prev, fieldErrors: {}, error: null, submitting: true }
        : prev,
    );
    try {
      const updated = await repository.updateSavedFood(foodId, parsed.payload);
      if (!mountedRef.current) {
        return;
      }
      setEditState(null);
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
      if (error instanceof ApiError && error.status === 404) {
        setEditState(null);
        setStatusBanner({
          message: "This Saved Food no longer exists. The list has been refreshed.",
        });
        await refreshList();
        return;
      }
      if (error instanceof ApiError && (error.status === 400 || error.status === 409)) {
        const mapped = mapServerSavedFoodFieldErrors(error);
        setEditState((prev) =>
          prev && prev.foodId === foodId
            ? {
                ...prev,
                fieldErrors: mapped,
                error: Object.keys(mapped).length > 0 ? null : error.message,
                submitting: false,
              }
            : prev,
        );
      } else {
        setEditState((prev) =>
          prev && prev.foodId === foodId
            ? {
                ...prev,
                error: "Unable to update Saved Food. Check your connection and retry.",
                submitting: false,
              }
            : prev,
        );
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
      if (error instanceof ApiError && error.status === 404) {
        setConfirmDeleteId(null);
        setDeleteError(null);
        setStatusBanner({
          message: "This Saved Food no longer exists. The list has been refreshed.",
        });
        await refreshList();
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
    setLogState({
      foodId: food.id,
      clientRequestId: crypto.randomUUID(),
      mode: defaultMode,
      quantity: defaultMode === "serving" ? "1" : String(food.referenceAmount),
      entryDate: getLocalDateString(now, ownerTimeZone),
      mealSlot: getDefaultMealSlotForTime(now, ownerTimeZone),
      submitting: false,
      error: null,
      canRetry: false,
    });
    setEditState(null);
    setConfirmDeleteId(null);
    setDeleteError(null);
    setStatusBanner(null);
  }

  function updateLogState(patch: Partial<Omit<LogState, "clientRequestId">>, rotateKey: boolean) {
    const nextRequestId = rotateKey ? crypto.randomUUID() : null;
    setLogState((prev) => {
      if (!prev) {
        return prev;
      }
      return {
        ...prev,
        ...patch,
        clientRequestId: nextRequestId ?? prev.clientRequestId,
      };
    });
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
      if (scaled.loggedAmount <= 0) {
        return { error: "Quantity is too small to log (rounds to 0)." };
      }
      if (scaled.loggedAmount > SAVED_FOOD_AMOUNT_MAX) {
        return { error: `Logged amount must be at most ${SAVED_FOOD_AMOUNT_MAX}.` };
      }
      if (scaled.kcal > MEAL_KCAL_MAX) {
        return { error: `Calories must be between 0 and ${MEAL_KCAL_MAX} kcal.` };
      }
      if (
        scaled.proteinG > MEAL_MACRO_MAX ||
        scaled.carbsG > MEAL_MACRO_MAX ||
        scaled.fatG > MEAL_MACRO_MAX
      ) {
        return { error: `Macros must be between 0 and ${MEAL_MACRO_MAX} g.` };
      }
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

    const validated = CreateMealRequestSchema.safeParse({
      clientRequestId: logState.clientRequestId,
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
        // Keep logState.clientRequestId intact so Retry replays the exact same idempotency key.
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

  const bannerTargetDate = statusBanner?.targetDate;

  return (
    <div className="stack-md">
      {statusBanner ? (
        <div className="m3-banner-success diary-status-banner">
          <output>{statusBanner.message}</output>
          {bannerTargetDate && onOpenDiary ? (
            <button
              type="button"
              className="m3-btn-outlined"
              onClick={() => onOpenDiary(bannerTargetDate)}
            >
              Open Diary
            </button>
          ) : null}
        </div>
      ) : null}

      <section className="m3-card stack-md" aria-labelledby="saved-foods-heading">
        <div className="saved-food-card-header">
          <div className="stack-xs saved-food-card-title">
            <h2 id="saved-foods-heading" className="section-title">
              Saved Foods
            </h2>
            <span className="muted-text">
              {items.length} {items.length === 1 ? "template" : "templates"} · {ownerTimeZone}
            </span>
          </div>
          {!createOpen ? (
            <div className="public-food-header-actions">
              <button
                ref={importButtonRef}
                type="button"
                className="m3-btn-outlined"
                onClick={() => {
                  setPublicImportOpen((prev) => !prev);
                  setStatusBanner(null);
                }}
              >
                Import from public database
              </button>
              <button type="button" className="m3-btn-filled" onClick={handleOpenCreate}>
                + New Saved Food
              </button>
            </div>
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
              maxLength={SAVED_FOOD_SEARCH_MAX}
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

        {publicImportOpen && !createOpen ? (
          enablePublicDatasets ? (
            <PublicFoodSearchPanel
              repository={repository}
              idPrefix="saved-foods-public-search"
              title="Import from public database"
              actionLabel="Inspect & import"
              onSelectCandidate={handleSelectPublicCandidate}
              onClose={handleClosePublicImport}
              onUnauthorized={onUnauthorized}
              onOpenSettings={onOpenSettings}
            />
          ) : (
            <div className="m3-card-tonal stack-sm">
              <p className="muted-text">
                Public nutrition dataset lookups are disabled. Enable them in Settings to search and
                import foods.
              </p>
              <div className="diary-meal-actions">
                {onOpenSettings ? (
                  <button type="button" className="m3-btn-filled" onClick={onOpenSettings}>
                    Open Settings
                  </button>
                ) : null}
                <button type="button" className="m3-btn-outlined" onClick={handleClosePublicImport}>
                  Close
                </button>
              </div>
            </div>
          )
        ) : null}

        {createOpen ? (
          <div className="m3-card-tonal stack-md">
            <div className="stack-xs">
              <h3 className="section-title">
                {importSourceLabel ? "Inspect & save imported food" : "New Saved Food"}
              </h3>
              {importSourceLabel ? (
                <p className="muted-text">
                  Pre-filled from {importSourceLabel}. Review and edit before saving.
                </p>
              ) : null}
            </div>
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
                setImportSourceLabel(null);
                setCreateFieldErrors({});
                setCreateError(null);
              }}
            />
          </div>
        ) : null}

        {!searchError && items.length === 0 ? (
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
            const isEditing = editState !== null && editState.foodId === food.id;
            const isConfirmingDelete = confirmDeleteId === food.id;
            const isDeleting = deletingFoodId === food.id;
            const isLogging = logState?.foodId === food.id;
            const itemDeleteError = deleteError?.foodId === food.id ? deleteError.message : null;
            const logQtyHasError = Boolean(logPreview && "error" in logPreview);
            const logQtyErrorId = `log-qty-${food.id}-error`;

            return (
              <li key={food.id} className="m3-card stack-sm">
                {isEditing ? (
                  <SavedFoodForm
                    idPrefix={`edit-saved-food-${food.id}`}
                    values={editState.values}
                    fieldErrors={editState.fieldErrors}
                    submitError={editState.error}
                    submitting={editState.submitting}
                    submitLabel="Save changes"
                    submittingLabel="Saving..."
                    onChange={handleEditChange}
                    onSubmit={() => handleSubmitEdit(food.id)}
                    onCancel={() => setEditState(null)}
                  />
                ) : (
                  <>
                    <div className="saved-food-card-header">
                      <div className="stack-xs saved-food-card-title">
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
                        <span className="m3-chip m3-chip-wrap">
                          1 {food.defaultServingLabel ?? "serving"} = {food.defaultServingAmount}{" "}
                          {food.referenceUnit}
                        </span>
                      ) : food.defaultServingLabel ? (
                        <span className="m3-chip m3-chip-wrap">{food.defaultServingLabel}</span>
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
                              aria-invalid={logQtyHasError || undefined}
                              aria-describedby={logQtyHasError ? logQtyErrorId : undefined}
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
                            <div className="saved-food-card-header">
                              <span className="muted-text diary-tabular saved-food-card-title">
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
                          <span id={logQtyErrorId} className="field-error" role="alert">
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
                            onClick={() => setLogState(null)}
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
                            setEditState(null);
                            setLogState(null);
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
