import { useMemo, useState } from "react";
import { MEAL_KCAL_MAX, MEAL_MACRO_MAX } from "../../shared/diary.ts";
import {
  checkMacroCalorieConsistency,
  scaleSavedFoodNutrition,
  type ScaledNutritionResult,
} from "../../shared/nutrition.ts";
import {
  getPublicDatasetProviderLabel,
  type PublicFoodCandidate,
} from "../../shared/publicFoods.ts";
import { SAVED_FOOD_AMOUNT_MAX } from "../../shared/savedFoods.ts";
import { parseStrictNumber } from "./numberParsing.ts";

export interface PublicFoodScalePreview {
  readonly scaled?: ScaledNutritionResult;
  readonly error?: string;
}

/**
 * Scales a 100 g / 100 ml public nutrition candidate deterministically to rawAmount,
 * surfacing explicit overflow errors when values exceed Meal Entry bounds.
 */
export function computePublicFoodScalePreview(
  candidate: PublicFoodCandidate,
  rawAmount: string,
): PublicFoodScalePreview {
  const parsed = parseStrictNumber(rawAmount, `Amount (${candidate.referenceUnit})`, "100");
  if (parsed.error || parsed.value === undefined) {
    return { error: parsed.error ?? `Enter a valid amount in ${candidate.referenceUnit}.` };
  }
  if (parsed.value <= 0) {
    return { error: "Amount must be greater than 0." };
  }
  if (parsed.value > SAVED_FOOD_AMOUNT_MAX) {
    return { error: `Amount must be at most ${SAVED_FOOD_AMOUNT_MAX} ${candidate.referenceUnit}.` };
  }

  try {
    const scaled = scaleSavedFoodNutrition(candidate, parsed.value);
    if (scaled.loggedAmount <= 0) {
      return { error: "Amount is too small to log (rounds to 0)." };
    }
    if (scaled.loggedAmount > SAVED_FOOD_AMOUNT_MAX) {
      return {
        error: `Scaled amount must be at most ${SAVED_FOOD_AMOUNT_MAX} ${candidate.referenceUnit}.`,
      };
    }
    if (scaled.kcal > MEAL_KCAL_MAX) {
      return { error: `Scaled calories exceed the maximum of ${MEAL_KCAL_MAX} kcal.` };
    }
    if (
      scaled.proteinG > MEAL_MACRO_MAX ||
      scaled.carbsG > MEAL_MACRO_MAX ||
      scaled.fatG > MEAL_MACRO_MAX
    ) {
      return { error: `Scaled macronutrients exceed the maximum of ${MEAL_MACRO_MAX} g.` };
    }
    return { scaled };
  } catch (error: unknown) {
    return {
      error: error instanceof Error ? error.message : "Unable to calculate scaled portion.",
    };
  }
}

export interface PublicFoodScalerProps {
  idPrefix: string;
  candidate: PublicFoodCandidate;
  confirmLabel: string;
  onApply: (candidate: PublicFoodCandidate, scaled: ScaledNutritionResult) => void;
  onBack: () => void;
}

/**
 * Inline portion scaler shared by DiaryView Quick Log and EstimationPreview item replacement.
 * Uses type="button" controls only so it never accidentally submits an outer <form>.
 */
export function PublicFoodScaler({
  idPrefix,
  candidate,
  confirmLabel,
  onApply,
  onBack,
}: PublicFoodScalerProps) {
  const defaultAmount =
    candidate.defaultServingAmount !== null ? String(candidate.defaultServingAmount) : "100";
  const [amountInput, setAmountInput] = useState(defaultAmount);

  const preview = useMemo(
    () => computePublicFoodScalePreview(candidate, amountInput),
    [candidate, amountInput],
  );
  const consistency = useMemo(() => {
    if (!preview.scaled) {
      return null;
    }
    return checkMacroCalorieConsistency(
      preview.scaled.kcal,
      preview.scaled.proteinG,
      preview.scaled.carbsG,
      preview.scaled.fatG,
    );
  }, [preview.scaled]);

  const inputId = `${idPrefix}-scale-amount`;
  const errorId = `${idPrefix}-scale-error`;

  return (
    <div className="m3-card stack-sm public-food-panel">
      <div className="saved-food-card-header">
        <div className="stack-xs saved-food-card-title">
          <strong>{candidate.name}</strong>
          <span className="muted-text">
            {getPublicDatasetProviderLabel(candidate.provider)} #{candidate.externalId} ·{" "}
            {candidate.kcal} kcal / 100 {candidate.referenceUnit}
          </span>
        </div>
        <button type="button" className="m3-btn-outlined" onClick={onBack}>
          Back to results
        </button>
      </div>

      <div className="stack-sm">
        <label htmlFor={inputId} className="field-label">
          Portion amount ({candidate.referenceUnit})
        </label>
        <div className="m3-field-group">
          <input
            id={inputId}
            type="text"
            inputMode="decimal"
            className="m3-input diary-tabular"
            value={amountInput}
            aria-invalid={Boolean(preview.error) || undefined}
            aria-describedby={preview.error ? errorId : undefined}
            onChange={(event) => setAmountInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                if (preview.scaled) {
                  onApply(candidate, preview.scaled);
                }
              }
            }}
          />
          <button type="button" className="m3-btn-outlined" onClick={() => setAmountInput("100")}>
            100 {candidate.referenceUnit}
          </button>
        </div>
        {preview.error ? (
          <span id={errorId} className="field-error" role="alert">
            {preview.error}
          </span>
        ) : null}
      </div>

      {preview.scaled ? (
        <div className="stack-xs">
          <output className="saved-food-card-header">
            <span className="muted-text diary-tabular">
              Scaled ({preview.scaled.loggedAmount} {candidate.referenceUnit}): P{" "}
              {preview.scaled.proteinG}g · C {preview.scaled.carbsG}g · F {preview.scaled.fatG}g
            </span>
            <strong className="diary-tabular">{preview.scaled.kcal} kcal</strong>
          </output>
          {consistency?.hasWarning ? (
            <output className="m3-banner-warning">
              Macro Consistency Warning: 4-4-9 estimate is ~{consistency.expectedKcal} kcal (differs
              by {consistency.deltaKcal} kcal).
            </output>
          ) : null}
        </div>
      ) : null}

      <div className="diary-meal-actions">
        <button
          type="button"
          className="m3-btn-filled"
          disabled={!preview.scaled}
          onClick={() => {
            if (preview.scaled) {
              onApply(candidate, preview.scaled);
            }
          }}
        >
          {confirmLabel}
        </button>
        <button type="button" className="m3-btn-outlined" onClick={onBack}>
          Cancel
        </button>
      </div>
    </div>
  );
}
