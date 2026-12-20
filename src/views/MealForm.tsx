import { useMemo, type FormEvent } from "react";
import type { MealEntry, MealFieldErrors, MealSlot } from "../../shared/diary.ts";
import { checkMacroCalorieConsistency } from "../../shared/nutrition.ts";
import { parseStrictInteger, parseStrictNumber } from "./numberParsing.ts";

export interface MealFormValues {
  name: string;
  entryDate: string;
  mealSlot: MealSlot | "";
  kcal: string;
  proteinG: string;
  carbsG: string;
  fatG: string;
  assumption: string;
}

export interface ParsedMealFormNumbers {
  kcal?: number;
  proteinG?: number;
  carbsG?: number;
  fatG?: number;
  errors: MealFieldErrors;
}

export function parseMealNumbers(
  values: Pick<MealFormValues, "kcal" | "proteinG" | "carbsG" | "fatG">,
): ParsedMealFormNumbers {
  const kcal = parseStrictInteger(values.kcal, "Calories");
  const proteinG = parseStrictNumber(values.proteinG, "Protein", "12.5");
  const carbsG = parseStrictNumber(values.carbsG, "Carbs", "12.5");
  const fatG = parseStrictNumber(values.fatG, "Fat", "12.5");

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

export function createEmptyMealForm(entryDate: string, defaultSlot: MealSlot): MealFormValues {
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

export function mealToFormValues(meal: MealEntry): MealFormValues {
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

export interface MealFormProps {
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

export function MealForm({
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
  const { kcal: rawKcal, proteinG: rawProtein, carbsG: rawCarbs, fatG: rawFat } = values;

  const livePreview = useMemo(() => {
    const parsed = parseMealNumbers({
      kcal: rawKcal,
      proteinG: rawProtein,
      carbsG: rawCarbs,
      fatG: rawFat,
    });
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
  }, [rawKcal, rawProtein, rawCarbs, rawFat]);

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
            aria-describedby={fieldErrors.mealSlot ? `${idPrefix}-slot-error` : undefined}
          >
            <option value="breakfast">Breakfast</option>
            <option value="lunch">Lunch</option>
            <option value="dinner">Dinner</option>
            <option value="snack">Snack</option>
            <option value="">Uncategorized</option>
          </select>
          {fieldErrors.mealSlot ? (
            <span id={`${idPrefix}-slot-error`} className="field-error" role="alert">
              {fieldErrors.mealSlot}
            </span>
          ) : null}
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
