import { useMemo, useState, type FormEvent } from "react";
import type { MealFieldErrors, MealSlot } from "../../shared/diary.ts";
import type { EstimationConfidence, EstimationItemSource } from "../../shared/estimation.ts";
import {
  checkMacroCalorieConsistency,
  roundMacroG,
  type ScaledNutritionResult,
} from "../../shared/nutrition.ts";
import { PUBLIC_DATASET_PROVIDER_ID, type PublicFoodCandidate } from "../../shared/publicFoods.ts";
import type { ReferenceUnit } from "../../shared/savedFoods.ts";
import type { DataRepository } from "../data/repository.ts";
import { parseMealNumbers } from "./MealForm.tsx";
import { parseStrictInteger } from "./numberParsing.ts";
import { PublicFoodScaler } from "./PublicFoodScaler.tsx";
import { PublicFoodSearchPanel } from "./PublicFoodSearchPanel.tsx";

export interface DraftMealItem {
  readonly key: string;
  readonly clientRequestId: string;
  readonly included: boolean;
  readonly name: string;
  readonly mealSlot: MealSlot | "";
  readonly kcal: string;
  readonly proteinG: string;
  readonly carbsG: string;
  readonly fatG: string;
  readonly assumption: string;
  readonly source: EstimationItemSource;
  readonly confidence: EstimationConfidence;
  readonly savedFoodId: string | null;
  readonly loggedAmount: number | null;
  readonly loggedUnit: ReferenceUnit | null;
  readonly fieldErrors: MealFieldErrors;
  readonly error: string | null;
  readonly savedFoodMissing: boolean;
}

export interface DraftHydrationItem {
  readonly clientRequestId: string;
  readonly included: boolean;
  readonly amountMl: string;
  readonly error: string | null;
}

export interface EstimationPreviewState {
  readonly providerId: string;
  readonly rawInput: string;
  readonly items: readonly DraftMealItem[];
  readonly hydration: DraftHydrationItem | null;
  readonly confirming: boolean;
  readonly summaryError: string | null;
}

const CONFIDENCE_LABELS: Record<EstimationConfidence, string> = {
  high: "High confidence",
  medium: "Medium confidence",
  low: "Low confidence",
};

function getProviderLabel(providerId: string): string {
  if (providerId === "saved_foods_local") {
    return "Saved Food match";
  }
  if (providerId === "gemini") {
    return "AI estimate";
  }
  if (providerId === PUBLIC_DATASET_PROVIDER_ID) {
    return "Public database";
  }
  return "Draft estimate";
}

export interface EstimationPreviewProps {
  preview: EstimationPreviewState;
  repository?: DataRepository;
  enablePublicDatasets?: boolean;
  onUnauthorized?: () => void;
  onOpenSettings?: () => void;
  onApplyPublicFood?: (
    itemKey: string,
    candidate: PublicFoodCandidate,
    scaled: ScaledNutritionResult,
  ) => void;
  onItemFieldChange: <
    K extends
      | "included"
      | "name"
      | "mealSlot"
      | "kcal"
      | "proteinG"
      | "carbsG"
      | "fatG"
      | "assumption",
  >(
    itemKey: string,
    field: K,
    value: DraftMealItem[K],
  ) => void;
  onUnlinkAndRetryItem: (itemKey: string) => void;
  onHydrationChange: (patch: Partial<Pick<DraftHydrationItem, "included" | "amountMl">>) => void;
  onConfirm: () => Promise<void>;
  onDiscard: () => void;
}

export function EstimationPreview({
  preview,
  repository,
  enablePublicDatasets = false,
  onUnauthorized,
  onOpenSettings,
  onApplyPublicFood,
  onItemFieldChange,
  onUnlinkAndRetryItem,
  onHydrationChange,
  onConfirm,
  onDiscard,
}: EstimationPreviewProps) {
  const [searchingItemKey, setSearchingItemKey] = useState<string | null>(null);
  const [pendingCandidate, setPendingCandidate] = useState<PublicFoodCandidate | null>(null);
  const canSearchPublicFoods = Boolean(enablePublicDatasets && repository && onApplyPublicFood);
  const isSearchingActive =
    searchingItemKey !== null &&
    preview.items.some((item) => item.key === searchingItemKey && item.included);
  const includedTotals = useMemo(() => {
    let kcal = 0;
    let proteinG = 0;
    let carbsG = 0;
    let fatG = 0;
    let count = 0;

    for (const item of preview.items) {
      if (!item.included) {
        continue;
      }
      count += 1;
      const parsed = parseMealNumbers(item);
      if (parsed.kcal !== undefined && parsed.kcal >= 0) {
        kcal += parsed.kcal;
      }
      if (parsed.proteinG !== undefined && parsed.proteinG >= 0) {
        proteinG += parsed.proteinG;
      }
      if (parsed.carbsG !== undefined && parsed.carbsG >= 0) {
        carbsG += parsed.carbsG;
      }
      if (parsed.fatG !== undefined && parsed.fatG >= 0) {
        fatG += parsed.fatG;
      }
    }

    return {
      count,
      kcal,
      proteinG: roundMacroG(proteinG),
      carbsG: roundMacroG(carbsG),
      fatG: roundMacroG(fatG),
    };
  }, [preview.items]);

  const hydrationIncludedCount = preview.hydration?.included ? 1 : 0;
  const totalSelected = includedTotals.count + hydrationIncludedCount;

  const hydrationLiveValid = useMemo(() => {
    if (!preview.hydration || !preview.hydration.included) {
      return null;
    }
    return parseStrictInteger(preview.hydration.amountMl, "Hydration (ml)");
  }, [preview.hydration]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSearchingActive) {
      return;
    }
    void onConfirm();
  }

  return (
    <form
      className="m3-card-tonal stack-md"
      aria-label="Estimation preview and confirm"
      noValidate
      onSubmit={handleSubmit}
    >
      <div className="row-between estimation-preview-header">
        <div className="stack-xs">
          <h3 className="section-title">Preview &amp; Confirm</h3>
          <div className="diary-chip-row">
            <span className="m3-chip">{getProviderLabel(preview.providerId)}</span>
            <span className="m3-chip m3-chip-wrap diary-tabular">
              {includedTotals.kcal} kcal · P {includedTotals.proteinG}g · C {includedTotals.carbsG}g
              · F {includedTotals.fatG}g
            </span>
          </div>
        </div>
        <button
          type="button"
          className="m3-btn-outlined"
          disabled={preview.confirming}
          onClick={onDiscard}
        >
          Discard
        </button>
      </div>

      <p className="muted-text" style={{ overflowWrap: "anywhere" }}>
        Review and edit items before saving to your Diary Day. Original input:{" "}
        <em>&ldquo;{preview.rawInput}&rdquo;</em>
      </p>

      {preview.summaryError ? (
        <div className="m3-banner-error" role="alert">
          {preview.summaryError}
        </div>
      ) : null}

      {preview.items.length > 0 ? (
        <ul className="diary-meal-list stack-sm">
          {preview.items.map((item, idx) => {
            const parsedNums = parseMealNumbers(item);
            const consistency =
              parsedNums.kcal !== undefined &&
              parsedNums.proteinG !== undefined &&
              parsedNums.carbsG !== undefined &&
              parsedNums.fatG !== undefined &&
              parsedNums.kcal >= 0 &&
              parsedNums.proteinG >= 0 &&
              parsedNums.carbsG >= 0 &&
              parsedNums.fatG >= 0
                ? checkMacroCalorieConsistency(
                    parsedNums.kcal,
                    parsedNums.proteinG,
                    parsedNums.carbsG,
                    parsedNums.fatG,
                  )
                : null;
            const prefix = `estimate-item-${item.key}`;

            return (
              <li key={item.key} className="m3-card stack-sm estimation-preview-item">
                <div className="row-between estimation-checkbox-row">
                  <label className="estimation-checkbox-label" htmlFor={`${prefix}-included`}>
                    <input
                      id={`${prefix}-included`}
                      type="checkbox"
                      checked={item.included}
                      disabled={preview.confirming}
                      onChange={(event) => {
                        const nextIncluded = event.target.checked;
                        if (!nextIncluded && searchingItemKey === item.key) {
                          setPendingCandidate(null);
                          setSearchingItemKey(null);
                        }
                        onItemFieldChange(item.key, "included", nextIncluded);
                      }}
                    />
                    <span>Include item {idx + 1}</span>
                  </label>
                  <div className="diary-chip-row">
                    {item.source === "saved_food" ? (
                      <span className="m3-chip">Saved Food</span>
                    ) : null}
                    {item.loggedAmount !== null && item.loggedUnit !== null ? (
                      <span className="m3-chip diary-tabular">
                        {item.loggedAmount} {item.loggedUnit}
                      </span>
                    ) : null}
                    <span className="m3-chip">{CONFIDENCE_LABELS[item.confidence]}</span>
                  </div>
                </div>

                <div className="form-grid-macros">
                  <div className="stack-sm">
                    <label htmlFor={`${prefix}-name`} className="field-label">
                      Meal name
                    </label>
                    <input
                      id={`${prefix}-name`}
                      type="text"
                      className="m3-input"
                      value={item.name}
                      disabled={preview.confirming || !item.included}
                      onChange={(event) => onItemFieldChange(item.key, "name", event.target.value)}
                      aria-invalid={Boolean(item.fieldErrors.name) || undefined}
                      aria-describedby={item.fieldErrors.name ? `${prefix}-name-error` : undefined}
                    />
                    {item.fieldErrors.name ? (
                      <span id={`${prefix}-name-error`} className="field-error" role="alert">
                        {item.fieldErrors.name}
                      </span>
                    ) : null}
                  </div>

                  <div className="stack-sm">
                    <label htmlFor={`${prefix}-slot`} className="field-label">
                      Meal slot
                    </label>
                    <select
                      id={`${prefix}-slot`}
                      className="m3-input m3-select"
                      value={item.mealSlot}
                      disabled={preview.confirming || !item.included}
                      onChange={(event) =>
                        onItemFieldChange(item.key, "mealSlot", event.target.value as MealSlot | "")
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

                <div className="form-grid-macros">
                  <div className="stack-sm">
                    <label htmlFor={`${prefix}-kcal`} className="field-label">
                      Calories (kcal)
                    </label>
                    <input
                      id={`${prefix}-kcal`}
                      type="text"
                      inputMode="numeric"
                      className="m3-input diary-tabular"
                      value={item.kcal}
                      disabled={preview.confirming || !item.included}
                      onChange={(event) => onItemFieldChange(item.key, "kcal", event.target.value)}
                      aria-invalid={Boolean(item.fieldErrors.kcal) || undefined}
                      aria-describedby={item.fieldErrors.kcal ? `${prefix}-kcal-error` : undefined}
                    />
                    {item.fieldErrors.kcal ? (
                      <span id={`${prefix}-kcal-error`} className="field-error" role="alert">
                        {item.fieldErrors.kcal}
                      </span>
                    ) : null}
                  </div>

                  <div className="stack-sm">
                    <label htmlFor={`${prefix}-protein`} className="field-label">
                      Protein (g)
                    </label>
                    <input
                      id={`${prefix}-protein`}
                      type="text"
                      inputMode="decimal"
                      className="m3-input diary-tabular"
                      value={item.proteinG}
                      disabled={preview.confirming || !item.included}
                      onChange={(event) =>
                        onItemFieldChange(item.key, "proteinG", event.target.value)
                      }
                      aria-invalid={Boolean(item.fieldErrors.proteinG) || undefined}
                      aria-describedby={
                        item.fieldErrors.proteinG ? `${prefix}-protein-error` : undefined
                      }
                    />
                    {item.fieldErrors.proteinG ? (
                      <span id={`${prefix}-protein-error`} className="field-error" role="alert">
                        {item.fieldErrors.proteinG}
                      </span>
                    ) : null}
                  </div>

                  <div className="stack-sm">
                    <label htmlFor={`${prefix}-carbs`} className="field-label">
                      Carbs (g)
                    </label>
                    <input
                      id={`${prefix}-carbs`}
                      type="text"
                      inputMode="decimal"
                      className="m3-input diary-tabular"
                      value={item.carbsG}
                      disabled={preview.confirming || !item.included}
                      onChange={(event) =>
                        onItemFieldChange(item.key, "carbsG", event.target.value)
                      }
                      aria-invalid={Boolean(item.fieldErrors.carbsG) || undefined}
                      aria-describedby={
                        item.fieldErrors.carbsG ? `${prefix}-carbs-error` : undefined
                      }
                    />
                    {item.fieldErrors.carbsG ? (
                      <span id={`${prefix}-carbs-error`} className="field-error" role="alert">
                        {item.fieldErrors.carbsG}
                      </span>
                    ) : null}
                  </div>

                  <div className="stack-sm">
                    <label htmlFor={`${prefix}-fat`} className="field-label">
                      Fat (g)
                    </label>
                    <input
                      id={`${prefix}-fat`}
                      type="text"
                      inputMode="decimal"
                      className="m3-input diary-tabular"
                      value={item.fatG}
                      disabled={preview.confirming || !item.included}
                      onChange={(event) => onItemFieldChange(item.key, "fatG", event.target.value)}
                      aria-invalid={Boolean(item.fieldErrors.fatG) || undefined}
                      aria-describedby={item.fieldErrors.fatG ? `${prefix}-fat-error` : undefined}
                    />
                    {item.fieldErrors.fatG ? (
                      <span id={`${prefix}-fat-error`} className="field-error" role="alert">
                        {item.fieldErrors.fatG}
                      </span>
                    ) : null}
                  </div>
                </div>

                <div className="stack-sm">
                  <label htmlFor={`${prefix}-assumption`} className="field-label">
                    Assumption / note
                  </label>
                  <input
                    id={`${prefix}-assumption`}
                    type="text"
                    className="m3-input"
                    value={item.assumption}
                    disabled={preview.confirming || !item.included}
                    onChange={(event) =>
                      onItemFieldChange(item.key, "assumption", event.target.value)
                    }
                    aria-invalid={Boolean(item.fieldErrors.assumption) || undefined}
                    aria-describedby={
                      item.fieldErrors.assumption ? `${prefix}-assumption-error` : undefined
                    }
                  />
                  {item.fieldErrors.assumption ? (
                    <span id={`${prefix}-assumption-error`} className="field-error" role="alert">
                      {item.fieldErrors.assumption}
                    </span>
                  ) : null}
                </div>

                {canSearchPublicFoods && item.included && repository && onApplyPublicFood ? (
                  <div className="stack-sm">
                    {searchingItemKey === item.key ? (
                      pendingCandidate ? (
                        <PublicFoodScaler
                          idPrefix={`${prefix}-public-scale`}
                          candidate={pendingCandidate}
                          confirmLabel="Apply to item"
                          onBack={() => setPendingCandidate(null)}
                          onApply={(candidate, scaled) => {
                            onApplyPublicFood(item.key, candidate, scaled);
                            setPendingCandidate(null);
                            setSearchingItemKey(null);
                          }}
                        />
                      ) : (
                        <PublicFoodSearchPanel
                          repository={repository}
                          idPrefix={`${prefix}-public-search`}
                          title="Replace from public database"
                          actionLabel="Select"
                          initialQuery={item.name}
                          onSelectCandidate={(candidate) => setPendingCandidate(candidate)}
                          onClose={() => {
                            setPendingCandidate(null);
                            setSearchingItemKey(null);
                          }}
                          onUnauthorized={onUnauthorized}
                          onOpenSettings={onOpenSettings}
                        />
                      )
                    ) : (
                      <div>
                        <button
                          type="button"
                          className="m3-btn-outlined"
                          disabled={preview.confirming}
                          onClick={() => {
                            setPendingCandidate(null);
                            setSearchingItemKey(item.key);
                          }}
                        >
                          Search public database
                        </button>
                      </div>
                    )}
                  </div>
                ) : null}

                {item.included && consistency?.hasWarning ? (
                  <output className="m3-banner-warning">
                    Macro Consistency Warning: 4-4-9 estimate is ~{consistency.expectedKcal} kcal
                    (differs by {consistency.deltaKcal} kcal). You can still save this entry.
                  </output>
                ) : null}

                {item.error ? (
                  <div className="m3-banner-error stack-sm" role="alert">
                    <span>{item.error}</span>
                    {item.savedFoodMissing ? (
                      <div>
                        <button
                          type="button"
                          className="m3-btn-outlined"
                          disabled={preview.confirming}
                          onClick={() => onUnlinkAndRetryItem(item.key)}
                        >
                          Unlink &amp; retry as estimated
                        </button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {preview.hydration ? (
        <div className="m3-card stack-sm">
          <label className="estimation-checkbox-label" htmlFor="estimate-hydration-included">
            <input
              id="estimate-hydration-included"
              type="checkbox"
              checked={preview.hydration.included}
              disabled={preview.confirming}
              onChange={(event) => onHydrationChange({ included: event.target.checked })}
            />
            <span>Include estimated hydration (ml)</span>
          </label>
          <div className="stack-sm">
            <label htmlFor="estimate-hydration-amount" className="field-label">
              Water / fluid volume (ml)
            </label>
            <input
              id="estimate-hydration-amount"
              type="text"
              inputMode="numeric"
              className="m3-input diary-tabular"
              value={preview.hydration.amountMl}
              disabled={preview.confirming || !preview.hydration.included}
              onChange={(event) => onHydrationChange({ amountMl: event.target.value })}
              aria-invalid={
                Boolean(preview.hydration.error || hydrationLiveValid?.error) || undefined
              }
              aria-describedby={
                preview.hydration.error || hydrationLiveValid?.error
                  ? "estimate-hydration-amount-error"
                  : undefined
              }
            />
            {preview.hydration.error || hydrationLiveValid?.error ? (
              <span id="estimate-hydration-amount-error" className="field-error" role="alert">
                {preview.hydration.error ?? hydrationLiveValid?.error}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="diary-meal-actions">
        <button
          type="submit"
          className="m3-btn-filled"
          disabled={preview.confirming || totalSelected === 0 || isSearchingActive}
        >
          {preview.confirming ? "Saving..." : `Confirm & Save (${totalSelected})`}
        </button>
        <button
          type="button"
          className="m3-btn-outlined"
          disabled={preview.confirming}
          onClick={onDiscard}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
