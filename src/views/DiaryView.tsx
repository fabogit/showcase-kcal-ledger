import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  CreateMealRequestSchema,
  MEAL_FIELDS,
  UpdateMealRequestSchema,
  compareMealEntries,
  extractMealFieldErrors,
  type DailySnapshot,
  type MealEntry,
  type MealField,
  type MealFieldErrors,
  type MealSlot,
} from "../../shared/diary.ts";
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
import { ApiError } from "../data/apiError.ts";
import type { DataRepository } from "../data/repository.ts";

export interface DiaryViewProps {
  repository: DataRepository;
  onUnauthorized?: () => void;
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

const STRICT_INTEGER_PATTERN = /^-?\d+$/;
const STRICT_NUMBER_PATTERN = /^-?(?:\d+\.?\d*|\.\d+)$/;
const MEAL_FIELD_SET: ReadonlySet<string> = new Set<string>(MEAL_FIELDS);

interface MealFormValues {
  name: string;
  entryDate: string;
  mealSlot: MealSlot | "";
  kcal: string;
  proteinG: string;
  carbsG: string;
  fatG: string;
  assumption: string;
}

interface ParsedMealFormNumbers {
  kcal?: number;
  proteinG?: number;
  carbsG?: number;
  fatG?: number;
  errors: MealFieldErrors;
}

function parseStrictInteger(raw: string, label: string): { value?: number; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { error: `${label} is required.` };
  }
  if (!STRICT_INTEGER_PATTERN.test(trimmed)) {
    return { error: `Enter a whole number for ${label.toLowerCase()}.` };
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) {
    return { error: `Enter a valid whole number for ${label.toLowerCase()}.` };
  }
  return { value };
}

function parseStrictNumber(raw: string, label: string): { value?: number; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { error: `${label} is required.` };
  }
  if (!STRICT_NUMBER_PATTERN.test(trimmed)) {
    return { error: "Enter a valid number using a dot for decimals, e.g. 12.5." };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return { error: "Enter a valid number using a dot for decimals, e.g. 12.5." };
  }
  return { value };
}

function parseMealNumbers(values: MealFormValues): ParsedMealFormNumbers {
  const kcal = parseStrictInteger(values.kcal, "Calories");
  const proteinG = parseStrictNumber(values.proteinG, "Protein");
  const carbsG = parseStrictNumber(values.carbsG, "Carbs");
  const fatG = parseStrictNumber(values.fatG, "Fat");

  const errors: MealFieldErrors = {};
  if (kcal.error) errors.kcal = kcal.error;
  if (proteinG.error) errors.proteinG = proteinG.error;
  if (carbsG.error) errors.carbsG = carbsG.error;
  if (fatG.error) errors.fatG = fatG.error;

  return {
    kcal: kcal.value,
    proteinG: proteinG.value,
    carbsG: carbsG.value,
    fatG: fatG.value,
    errors,
  };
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

function clampPercent(value: number, target: number): number {
  if (target <= 0) {
    return 0;
  }
  return Math.min(100, Math.max(0, Math.round((value / target) * 100)));
}

function createEmptyMealForm(entryDate: string, defaultSlot: MealSlot): MealFormValues {
  return {
    name: "",
    entryDate,
    mealSlot: defaultSlot,
    kcal: "0",
    proteinG: "0",
    carbsG: "0",
    fatG: "0",
    assumption: "",
  };
}

function mealToFormValues(meal: MealEntry): MealFormValues {
  return {
    name: meal.name,
    entryDate: meal.entryDate,
    mealSlot: meal.mealSlot ?? "",
    kcal: String(meal.kcal),
    proteinG: String(meal.proteinG),
    carbsG: String(meal.carbsG),
    fatG: String(meal.fatG),
    assumption: meal.assumption ?? "",
  };
}

function rebuildSnapshotWithMeals(snapshot: DailySnapshot, nextMeals: MealEntry[]): DailySnapshot {
  const sortedMeals = [...nextMeals].sort(compareMealEntries);
  return {
    ...snapshot,
    meals: sortedMeals,
    summary: computeDailySummary(snapshot.date, sortedMeals, snapshot.hydration, snapshot.settings),
  };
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
  return (
    <div className="m3-card-tonal stack-xs">
      <span className="muted-text">{label}</span>
      <strong className="diary-tabular">
        {value} / {target} g
      </strong>
      <progress
        className={`m3-progress m3-progress-sm${isOver ? " m3-progress-over" : ""}`}
        aria-label={`${label} progress`}
        value={progressValue}
        max={max}
      />
    </div>
  );
}

interface MealFormProps {
  idPrefix: string;
  values: MealFormValues;
  fieldErrors: MealFieldErrors;
  submitError: string | null;
  submitting: boolean;
  submitLabel: string;
  submittingLabel: string;
  onChange: <K extends keyof MealFormValues>(field: K, value: MealFormValues[K]) => void;
  onSubmit: () => Promise<void>;
  onCancel: () => void;
  onRetry?: () => Promise<void>;
}

function MealForm({
  idPrefix,
  values,
  fieldErrors,
  submitError,
  submitting,
  submitLabel,
  submittingLabel,
  onChange,
  onSubmit,
  onCancel,
  onRetry,
}: MealFormProps) {
  const livePreview = useMemo(() => {
    const parsed = parseMealNumbers(values);
    if (
      parsed.kcal === undefined ||
      parsed.proteinG === undefined ||
      parsed.carbsG === undefined ||
      parsed.fatG === undefined ||
      parsed.kcal < 0 ||
      parsed.proteinG < 0 ||
      parsed.carbsG < 0 ||
      parsed.fatG < 0
    ) {
      return null;
    }
    return checkMacroCalorieConsistency(parsed.kcal, parsed.proteinG, parsed.carbsG, parsed.fatG);
  }, [values]);

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void onSubmit();
  }

  return (
    <form className="stack-md" noValidate onSubmit={handleFormSubmit}>
      <div className="stack-sm">
        <label htmlFor={`${idPrefix}-name`} className="field-label">
          Meal name
        </label>
        <input
          id={`${idPrefix}-name`}
          type="text"
          className="m3-input"
          value={values.name}
          onChange={(event) => onChange("name", event.target.value)}
          disabled={submitting}
          aria-invalid={Boolean(fieldErrors.name) || undefined}
          aria-describedby={fieldErrors.name ? `${idPrefix}-name-error` : undefined}
        />
        {fieldErrors.name ? (
          <span id={`${idPrefix}-name-error`} className="field-error" role="alert">
            {fieldErrors.name}
          </span>
        ) : null}
      </div>

      <div className="form-grid-macros">
        <div className="stack-sm">
          <label htmlFor={`${idPrefix}-date`} className="field-label">
            Meal date
          </label>
          <input
            id={`${idPrefix}-date`}
            type="date"
            className="m3-input m3-select"
            value={values.entryDate}
            onChange={(event) => onChange("entryDate", event.target.value)}
            disabled={submitting}
            aria-invalid={Boolean(fieldErrors.entryDate) || undefined}
            aria-describedby={fieldErrors.entryDate ? `${idPrefix}-date-error` : undefined}
          />
          {fieldErrors.entryDate ? (
            <span id={`${idPrefix}-date-error`} className="field-error" role="alert">
              {fieldErrors.entryDate}
            </span>
          ) : null}
        </div>

        <div className="stack-sm">
          <label htmlFor={`${idPrefix}-slot`} className="field-label">
            Meal slot
          </label>
          <select
            id={`${idPrefix}-slot`}
            className="m3-input m3-select"
            value={values.mealSlot}
            onChange={(event) => onChange("mealSlot", event.target.value as MealSlot | "")}
            disabled={submitting}
            aria-invalid={Boolean(fieldErrors.mealSlot) || undefined}
          >
            <option value="breakfast">Breakfast</option>
            <option value="lunch">Lunch</option>
            <option value="dinner">Dinner</option>
            <option value="snack">Snack</option>
            <option value="">Uncategorized</option>
          </select>
        </div>
      </div>

      <div className="form-grid-macros">
        <div className="stack-sm">
          <label htmlFor={`${idPrefix}-kcal`} className="field-label">
            Calories (kcal)
          </label>
          <input
            id={`${idPrefix}-kcal`}
            type="text"
            inputMode="numeric"
            className="m3-input"
            value={values.kcal}
            onChange={(event) => onChange("kcal", event.target.value)}
            disabled={submitting}
            aria-invalid={Boolean(fieldErrors.kcal) || undefined}
            aria-describedby={fieldErrors.kcal ? `${idPrefix}-kcal-error` : undefined}
          />
          {fieldErrors.kcal ? (
            <span id={`${idPrefix}-kcal-error`} className="field-error" role="alert">
              {fieldErrors.kcal}
            </span>
          ) : null}
        </div>

        <div className="stack-sm">
          <label htmlFor={`${idPrefix}-protein`} className="field-label">
            Protein (g)
          </label>
          <input
            id={`${idPrefix}-protein`}
            type="text"
            inputMode="decimal"
            className="m3-input"
            value={values.proteinG}
            onChange={(event) => onChange("proteinG", event.target.value)}
            disabled={submitting}
            aria-invalid={Boolean(fieldErrors.proteinG) || undefined}
            aria-describedby={fieldErrors.proteinG ? `${idPrefix}-protein-error` : undefined}
          />
          {fieldErrors.proteinG ? (
            <span id={`${idPrefix}-protein-error`} className="field-error" role="alert">
              {fieldErrors.proteinG}
            </span>
          ) : null}
        </div>

        <div className="stack-sm">
          <label htmlFor={`${idPrefix}-carbs`} className="field-label">
            Carbs (g)
          </label>
          <input
            id={`${idPrefix}-carbs`}
            type="text"
            inputMode="decimal"
            className="m3-input"
            value={values.carbsG}
            onChange={(event) => onChange("carbsG", event.target.value)}
            disabled={submitting}
            aria-invalid={Boolean(fieldErrors.carbsG) || undefined}
            aria-describedby={fieldErrors.carbsG ? `${idPrefix}-carbs-error` : undefined}
          />
          {fieldErrors.carbsG ? (
            <span id={`${idPrefix}-carbs-error`} className="field-error" role="alert">
              {fieldErrors.carbsG}
            </span>
          ) : null}
        </div>

        <div className="stack-sm">
          <label htmlFor={`${idPrefix}-fat`} className="field-label">
            Fat (g)
          </label>
          <input
            id={`${idPrefix}-fat`}
            type="text"
            inputMode="decimal"
            className="m3-input"
            value={values.fatG}
            onChange={(event) => onChange("fatG", event.target.value)}
            disabled={submitting}
            aria-invalid={Boolean(fieldErrors.fatG) || undefined}
            aria-describedby={fieldErrors.fatG ? `${idPrefix}-fat-error` : undefined}
          />
          {fieldErrors.fatG ? (
            <span id={`${idPrefix}-fat-error`} className="field-error" role="alert">
              {fieldErrors.fatG}
            </span>
          ) : null}
        </div>
      </div>

      <div className="stack-sm">
        <label htmlFor={`${idPrefix}-assumption`} className="field-label">
          Note / assumption (optional)
        </label>
        <input
          id={`${idPrefix}-assumption`}
          type="text"
          className="m3-input"
          value={values.assumption}
          onChange={(event) => onChange("assumption", event.target.value)}
          disabled={submitting}
          aria-invalid={Boolean(fieldErrors.assumption) || undefined}
          aria-describedby={fieldErrors.assumption ? `${idPrefix}-assumption-error` : undefined}
        />
        {fieldErrors.assumption ? (
          <span id={`${idPrefix}-assumption-error`} className="field-error" role="alert">
            {fieldErrors.assumption}
          </span>
        ) : null}
      </div>

      {livePreview?.hasWarning ? (
        <output className="m3-banner-warning">
          Macro Consistency Warning: 4-4-9 estimate is ~{livePreview.expectedKcal} kcal (differs by{" "}
          {livePreview.deltaKcal} kcal). You can still save this entry.
        </output>
      ) : null}

      {submitError ? (
        <div className="m3-banner-error stack-sm" role="alert">
          <span>{submitError}</span>
          {onRetry ? (
            <div>
              <button
                type="button"
                className="m3-btn-outlined"
                disabled={submitting}
                onClick={() => {
                  void onRetry();
                }}
              >
                Retry
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="diary-meal-actions">
        <button type="submit" className="m3-btn-filled" disabled={submitting}>
          {submitting ? submittingLabel : submitLabel}
        </button>
        <button type="button" className="m3-btn-outlined" disabled={submitting} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function DiaryView({ repository, onUnauthorized }: DiaryViewProps) {
  const [selectedDate, setSelectedDate] = useState<string | undefined>(undefined);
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

  const requestSeqRef = useRef(0);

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
    setEditingMealId(null);
    setEditValues(null);
    setEditError(null);
    setEditFieldErrors({});
    setEditCanRetry(false);
    setConfirmDeleteId(null);
    setDeleteError(null);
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

    setAddFieldErrors({});
    setAddSubmitting(true);
    try {
      const created = await repository.createMeal(validated.data);
      pendingClientRequestIdRef.current = null;
      setAddOpen(false);
      setAddCanRetry(false);

      if (created.entryDate === snapshot.date) {
        setSnapshot((prev) => {
          if (!prev || prev.date !== created.entryDate) {
            return prev;
          }
          const exists = prev.meals.some((entry) => entry.id === created.id);
          const nextMeals = exists
            ? prev.meals.map((entry) => (entry.id === created.id ? created : entry))
            : [...prev.meals, created];
          return rebuildSnapshotWithMeals(prev, nextMeals);
        });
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
      setAddSubmitting(false);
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

    setEditFieldErrors({});
    setEditSubmitting(true);
    try {
      const updated = await repository.updateMeal(mealId, validated.data);
      setEditingMealId(null);
      setEditValues(null);
      setEditCanRetry(false);

      if (updated.entryDate === snapshot.date) {
        setSnapshot((prev) => {
          if (!prev) {
            return prev;
          }
          return rebuildSnapshotWithMeals(
            prev,
            prev.meals.map((entry) => (entry.id === updated.id ? updated : entry)),
          );
        });
        setStatusBanner({ message: `Updated "${updated.name}".` });
      } else {
        setSnapshot((prev) => {
          if (!prev) {
            return prev;
          }
          return rebuildSnapshotWithMeals(
            prev,
            prev.meals.filter((entry) => entry.id !== updated.id),
          );
        });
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
      if (error instanceof ApiError && error.status === 400) {
        setEditFieldErrors(mapServerMealFieldErrors(error));
        setEditError(error.message);
        setEditCanRetry(false);
      } else {
        setEditError("Unable to update meal. Check your connection and retry.");
        setEditCanRetry(true);
      }
    } finally {
      setEditSubmitting(false);
    }
  }

  async function handleConfirmDelete(meal: MealEntry): Promise<void> {
    if (deletingMealId) {
      return;
    }
    setDeletingMealId(meal.id);
    setDeleteError(null);
    try {
      await repository.deleteMeal(meal.id);
      setConfirmDeleteId(null);
      setSnapshot((prev) => {
        if (!prev) {
          return prev;
        }
        return rebuildSnapshotWithMeals(
          prev,
          prev.meals.filter((entry) => entry.id !== meal.id),
        );
      });
      setStatusBanner({ message: `Deleted "${meal.name}".` });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
        onUnauthorized();
        return;
      }
      setDeleteError({
        mealId: meal.id,
        message: "Unable to delete meal. Check your connection and retry.",
      });
    } finally {
      setDeletingMealId(null);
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
  const kcalPercent = clampPercent(summary.totalKcal, summary.kcalTarget);
  const kcalDelta = summary.kcalTarget - summary.totalKcal;
  const isKcalOver = summary.totalKcal > summary.kcalTarget;

  return (
    <div className="stack-md">
      {dateNavCard}

      {statusBanner ? (
        <output className="m3-banner-success">
          <div className="row-between" style={{ flexWrap: "wrap" }}>
            <span>{statusBanner.message}</span>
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
        </output>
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

                        <div className="diary-chip-row">
                          <span className="m3-chip">{meal.source}</span>
                          {consistency.hasWarning ? (
                            <span
                              className="m3-chip m3-chip-warning"
                              title={`4-4-9 estimate: ~${consistency.expectedKcal} kcal (differs by ${consistency.deltaKcal} kcal)`}
                            >
                              Macro check
                            </span>
                          ) : null}
                        </div>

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
                                className="m3-btn-outlined m3-btn-danger-outlined"
                                aria-label={`Delete ${meal.name}`}
                                onClick={() => {
                                  setConfirmDeleteId(meal.id);
                                  setDeleteError(null);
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
