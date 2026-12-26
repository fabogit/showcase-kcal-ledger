import { useMemo, type FormEvent } from "react";
import type { MealEntry } from "../../shared/diary.ts";
import { checkMacroCalorieConsistency } from "../../shared/nutrition.ts";
import {
  CreateSavedFoodRequestSchema,
  DEFAULT_SERVING_AMOUNT_REQUIRED_ERROR,
  extractSavedFoodFieldErrors,
  normalizeCreateSavedFoodPayload,
  normalizeSavedFoodName,
  type ParsedCreateSavedFoodRequest,
  type ReferenceUnit,
  type SavedFood,
  type SavedFoodFieldErrors,
} from "../../shared/savedFoods.ts";
import { parseStrictInteger, parseStrictNumber } from "./numberParsing.ts";

export interface SavedFoodFormValues {
  name: string;
  referenceAmount: string;
  referenceUnit: ReferenceUnit;
  defaultServingAmount: string;
  defaultServingLabel: string;
  kcal: string;
  proteinG: string;
  carbsG: string;
  fatG: string;
}

export function createEmptySavedFoodForm(): SavedFoodFormValues {
  return {
    name: "",
    referenceAmount: "100",
    referenceUnit: "g",
    defaultServingAmount: "",
    defaultServingLabel: "",
    kcal: "0",
    proteinG: "0",
    carbsG: "0",
    fatG: "0",
  };
}

export function savedFoodToFormValues(food: SavedFood): SavedFoodFormValues {
  return {
    name: food.name,
    referenceAmount: String(food.referenceAmount),
    referenceUnit: food.referenceUnit,
    defaultServingAmount:
      food.defaultServingAmount !== null ? String(food.defaultServingAmount) : "",
    defaultServingLabel: food.defaultServingLabel ?? "",
    kcal: String(food.kcal),
    proteinG: String(food.proteinG),
    carbsG: String(food.carbsG),
    fatG: String(food.fatG),
  };
}

export function mealToSavedFoodFormValues(meal: MealEntry): SavedFoodFormValues {
  const hasPortion = meal.loggedAmount !== null && meal.loggedUnit !== null;
  return {
    name: meal.name,
    referenceAmount: hasPortion ? String(meal.loggedAmount) : "1",
    referenceUnit: hasPortion && meal.loggedUnit !== null ? meal.loggedUnit : "serving",
    defaultServingAmount: "",
    defaultServingLabel: "",
    kcal: String(meal.kcal),
    proteinG: String(meal.proteinG),
    carbsG: String(meal.carbsG),
    fatG: String(meal.fatG),
  };
}

export function parseSavedFoodFormValues(values: SavedFoodFormValues): {
  payload?: ParsedCreateSavedFoodRequest;
  errors: SavedFoodFieldErrors;
  summaryError?: string;
} {
  const errors: SavedFoodFieldErrors = {};

  const trimmedName = values.name.trim();
  if (!trimmedName || normalizeSavedFoodName(trimmedName).length === 0) {
    errors.name = "Food name is required.";
  }

  const refAmount = parseStrictNumber(values.referenceAmount, "Reference amount", "100");
  if (refAmount.error) {
    errors.referenceAmount = refAmount.error;
  }

  const rawDefaultAmount = values.defaultServingAmount.trim();
  let defaultServingAmount: number | null = null;
  if (rawDefaultAmount.length > 0) {
    const parsedDefaultAmount = parseStrictNumber(rawDefaultAmount, "Default serving amount", "55");
    if (parsedDefaultAmount.error) {
      errors.defaultServingAmount = parsedDefaultAmount.error;
    } else if (parsedDefaultAmount.value !== undefined) {
      defaultServingAmount = parsedDefaultAmount.value;
    }
  }

  const defaultServingLabel = values.defaultServingLabel.trim() || null;
  if (
    values.referenceUnit !== "serving" &&
    defaultServingLabel !== null &&
    defaultServingAmount === null &&
    !errors.defaultServingAmount
  ) {
    errors.defaultServingAmount = DEFAULT_SERVING_AMOUNT_REQUIRED_ERROR;
  }

  const kcal = parseStrictInteger(values.kcal, "Calories");
  const proteinG = parseStrictNumber(values.proteinG, "Protein", "12.5");
  const carbsG = parseStrictNumber(values.carbsG, "Carbs", "12.5");
  const fatG = parseStrictNumber(values.fatG, "Fat", "12.5");

  if (kcal.error) errors.kcal = kcal.error;
  if (proteinG.error) errors.proteinG = proteinG.error;
  if (carbsG.error) errors.carbsG = carbsG.error;
  if (fatG.error) errors.fatG = fatG.error;

  if (Object.keys(errors).length > 0) {
    return { errors };
  }

  const validated = CreateSavedFoodRequestSchema.safeParse({
    name: trimmedName,
    referenceAmount: refAmount.value,
    referenceUnit: values.referenceUnit,
    defaultServingAmount,
    defaultServingLabel,
    kcal: kcal.value,
    proteinG: proteinG.value,
    carbsG: carbsG.value,
    fatG: fatG.value,
  });

  if (!validated.success) {
    const formatted = extractSavedFoodFieldErrors(validated.error);
    return {
      errors: formatted.fieldErrors ?? {},
      summaryError: formatted.error,
    };
  }

  return {
    payload: normalizeCreateSavedFoodPayload(validated.data),
    errors: {},
  };
}

export interface SavedFoodFormProps {
  idPrefix: string;
  values: SavedFoodFormValues;
  fieldErrors: SavedFoodFieldErrors;
  submitError: string | null;
  submitting: boolean;
  submitLabel: string;
  submittingLabel: string;
  onChange: <K extends keyof SavedFoodFormValues>(field: K, value: SavedFoodFormValues[K]) => void;
  onSubmit: () => Promise<void>;
  onCancel: () => void;
}

export function SavedFoodForm({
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
}: SavedFoodFormProps) {
  const { kcal: rawKcal, proteinG: rawProtein, carbsG: rawCarbs, fatG: rawFat } = values;

  const livePreview = useMemo(() => {
    const kcal = parseStrictInteger(rawKcal, "Calories");
    const proteinG = parseStrictNumber(rawProtein, "Protein", "12.5");
    const carbsG = parseStrictNumber(rawCarbs, "Carbs", "12.5");
    const fatG = parseStrictNumber(rawFat, "Fat", "12.5");
    if (
      kcal.value === undefined ||
      proteinG.value === undefined ||
      carbsG.value === undefined ||
      fatG.value === undefined ||
      kcal.value < 0 ||
      proteinG.value < 0 ||
      carbsG.value < 0 ||
      fatG.value < 0
    ) {
      return null;
    }
    return checkMacroCalorieConsistency(kcal.value, proteinG.value, carbsG.value, fatG.value);
  }, [rawKcal, rawProtein, rawCarbs, rawFat]);

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void onSubmit();
  }

  return (
    <form className="stack-md" noValidate onSubmit={handleFormSubmit}>
      <div className="stack-sm">
        <label htmlFor={`${idPrefix}-name`} className="field-label">
          Food name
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
          <label htmlFor={`${idPrefix}-ref-amount`} className="field-label">
            Reference amount
          </label>
          <input
            id={`${idPrefix}-ref-amount`}
            type="text"
            inputMode="decimal"
            className="m3-input"
            value={values.referenceAmount}
            onChange={(event) => onChange("referenceAmount", event.target.value)}
            disabled={submitting}
            aria-invalid={Boolean(fieldErrors.referenceAmount) || undefined}
            aria-describedby={
              fieldErrors.referenceAmount ? `${idPrefix}-ref-amount-error` : undefined
            }
          />
          {fieldErrors.referenceAmount ? (
            <span id={`${idPrefix}-ref-amount-error`} className="field-error" role="alert">
              {fieldErrors.referenceAmount}
            </span>
          ) : null}
        </div>

        <div className="stack-sm">
          <label htmlFor={`${idPrefix}-ref-unit`} className="field-label">
            Reference unit
          </label>
          <select
            id={`${idPrefix}-ref-unit`}
            className="m3-input m3-select"
            value={values.referenceUnit}
            onChange={(event) => onChange("referenceUnit", event.target.value as ReferenceUnit)}
            disabled={submitting}
            aria-invalid={Boolean(fieldErrors.referenceUnit) || undefined}
            aria-describedby={fieldErrors.referenceUnit ? `${idPrefix}-ref-unit-error` : undefined}
          >
            <option value="g">g (grams)</option>
            <option value="ml">ml (milliliters)</option>
            <option value="serving">serving</option>
          </select>
          {fieldErrors.referenceUnit ? (
            <span id={`${idPrefix}-ref-unit-error`} className="field-error" role="alert">
              {fieldErrors.referenceUnit}
            </span>
          ) : null}
        </div>
      </div>

      <div className="form-grid-macros">
        <div className="stack-sm">
          <label htmlFor={`${idPrefix}-serving-amount`} className="field-label">
            Default serving amount ({values.referenceUnit})
          </label>
          <input
            id={`${idPrefix}-serving-amount`}
            type="text"
            inputMode="decimal"
            placeholder={values.referenceUnit === "g" ? "e.g. 55" : "optional"}
            className="m3-input"
            value={values.defaultServingAmount}
            onChange={(event) => onChange("defaultServingAmount", event.target.value)}
            disabled={submitting}
            aria-invalid={Boolean(fieldErrors.defaultServingAmount) || undefined}
            aria-describedby={
              fieldErrors.defaultServingAmount ? `${idPrefix}-serving-amount-error` : undefined
            }
          />
          {fieldErrors.defaultServingAmount ? (
            <span id={`${idPrefix}-serving-amount-error`} className="field-error" role="alert">
              {fieldErrors.defaultServingAmount}
            </span>
          ) : null}
        </div>

        <div className="stack-sm">
          <label htmlFor={`${idPrefix}-serving-label`} className="field-label">
            Default serving label (optional)
          </label>
          <input
            id={`${idPrefix}-serving-label`}
            type="text"
            placeholder="e.g. large egg"
            className="m3-input"
            value={values.defaultServingLabel}
            onChange={(event) => onChange("defaultServingLabel", event.target.value)}
            disabled={submitting}
            aria-invalid={Boolean(fieldErrors.defaultServingLabel) || undefined}
            aria-describedby={
              fieldErrors.defaultServingLabel ? `${idPrefix}-serving-label-error` : undefined
            }
          />
          {fieldErrors.defaultServingLabel ? (
            <span id={`${idPrefix}-serving-label-error`} className="field-error" role="alert">
              {fieldErrors.defaultServingLabel}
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

      {livePreview?.hasWarning ? (
        <output className="m3-banner-warning">
          Macro Consistency Warning: 4-4-9 estimate is ~{livePreview.expectedKcal} kcal (differs by{" "}
          {livePreview.deltaKcal} kcal). You can still save this food.
        </output>
      ) : null}

      {submitError ? (
        <div className="m3-banner-error" role="alert">
          {submitError}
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
