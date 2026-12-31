import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  PUBLIC_DATASETS_DISABLED_MESSAGE,
  PUBLIC_DATASET_QUERY_MAX,
  getPublicDatasetProviderLabel,
  type PublicDatasetWarning,
  type PublicFoodCandidate,
} from "../../shared/publicFoods.ts";
import { ApiError } from "../data/apiError.ts";
import type { DataRepository } from "../data/repository.ts";

export interface PublicFoodSearchPanelProps {
  repository: DataRepository;
  idPrefix: string;
  title?: string;
  actionLabel: string;
  initialQuery?: string;
  onSelectCandidate: (candidate: PublicFoodCandidate) => void;
  onClose: () => void;
  onUnauthorized?: () => void;
  onOpenSettings?: () => void;
}

/**
 * Shared public nutrition dataset search panel usable inside both SavedFoodsView
 * and EstimationPreview. Intentionally renders <section aria-label={title}> instead of <form>
 * so it can mount safely inside EstimationPreview's outer <form> without illegal nesting.
 */
export function PublicFoodSearchPanel({
  repository,
  idPrefix,
  title = "Search public nutrition database",
  actionLabel,
  initialQuery = "",
  onSelectCandidate,
  onClose,
  onUnauthorized,
  onOpenSettings,
}: PublicFoodSearchPanelProps) {
  const [query, setQuery] = useState(initialQuery);
  const [loading, setLoading] = useState(false);
  const [inFlightQuery, setInFlightQuery] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchedQuery, setSearchedQuery] = useState("");
  const [results, setResults] = useState<PublicFoodCandidate[]>([]);
  const [warnings, setWarnings] = useState<PublicDatasetWarning[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [errorDisabled, setErrorDisabled] = useState(false);
  const [canRetry, setCanRetry] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    inputRef.current?.focus();
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  function cancelInFlight(): void {
    abortRef.current?.abort();
    abortRef.current = null;
    requestSeqRef.current += 1;
  }

  async function runSearch(rawQuery: string): Promise<void> {
    const trimmed = rawQuery.trim();
    if (!trimmed) {
      cancelInFlight();
      setLoading(false);
      setError("Enter a food name or barcode to search.");
      setErrorDisabled(false);
      setCanRetry(false);
      return;
    }

    cancelInFlight();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = requestSeqRef.current;

    setLoading(true);
    setInFlightQuery(trimmed);
    setError(null);
    setErrorDisabled(false);
    setCanRetry(false);
    setWarnings([]);

    try {
      const response = await repository.searchPublicFoods({ q: trimmed }, controller.signal);
      if (!mountedRef.current || controller.signal.aborted || requestSeqRef.current !== seq) {
        return;
      }
      setResults(response.items);
      setWarnings(response.warnings);
      setSearchedQuery(response.query);
      setHasSearched(true);
    } catch (err: unknown) {
      if (controller.signal.aborted || !mountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      if (err instanceof ApiError && err.status === 401 && onUnauthorized) {
        onUnauthorized();
        return;
      }
      if (
        err instanceof ApiError &&
        err.status === 403 &&
        err.code === "public_datasets_disabled"
      ) {
        setError(PUBLIC_DATASETS_DISABLED_MESSAGE);
        setErrorDisabled(true);
        setCanRetry(false);
        return;
      }
      if (err instanceof ApiError && err.status === 429) {
        setError(
          err.retryAfterSeconds !== undefined
            ? `Public database rate limit reached. Retry in ${err.retryAfterSeconds}s.`
            : err.message,
        );
        setCanRetry(true);
        return;
      }
      if (
        err instanceof ApiError &&
        (err.status === 400 || err.status === 502 || err.status === 503 || err.status === 504)
      ) {
        setError(err.message);
        setCanRetry(err.status !== 400);
        return;
      }
      setError("Unable to search the public nutrition database. Check your connection and retry.");
      setCanRetry(true);
    } finally {
      if (mountedRef.current && requestSeqRef.current === seq) {
        setLoading(false);
        setInFlightQuery(null);
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      void runSearch(query);
    }
  }

  function handleClose(): void {
    cancelInFlight();
    onClose();
  }

  const inputId = `${idPrefix}-query`;
  const hintId = `${idPrefix}-hint`;
  const errorId = `${idPrefix}-error`;

  return (
    <section className="m3-card-tonal stack-md public-food-panel" aria-label={title}>
      <div className="saved-food-card-header">
        <div className="stack-xs saved-food-card-title">
          <h3 className="section-title">{title}</h3>
          {repository.mode === "demo" ? (
            <span className="m3-chip m3-chip-warning m3-chip-wrap">
              Demo sample dataset (no external requests)
            </span>
          ) : (
            <span id={hintId} className="muted-text">
              Results are normalized to 100 g or 100 ml. Review values before saving.
            </span>
          )}
        </div>
        <button type="button" className="m3-btn-outlined" onClick={handleClose}>
          Close
        </button>
      </div>

      <div className="stack-sm">
        <label htmlFor={inputId} className="field-label">
          Food name or barcode
        </label>
        <div className="m3-field-group">
          <input
            ref={inputRef}
            id={inputId}
            type="search"
            maxLength={PUBLIC_DATASET_QUERY_MAX}
            className="m3-input"
            placeholder="e.g. oats, yogurt, or 3017620422003"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              if (error) {
                setError(null);
                setErrorDisabled(false);
                setCanRetry(false);
              }
            }}
            onKeyDown={handleKeyDown}
            aria-invalid={Boolean(error) || undefined}
            aria-describedby={error ? errorId : repository.mode === "owner" ? hintId : undefined}
          />
          <button
            type="button"
            className="m3-btn-filled"
            disabled={loading && query.trim() === inFlightQuery}
            onClick={() => {
              void runSearch(query);
            }}
          >
            {loading && query.trim() === inFlightQuery ? "Searching..." : "Search"}
          </button>
        </div>
      </div>

      {loading ? (
        <output className="muted-text">Searching public nutrition database...</output>
      ) : null}

      {error ? (
        <div id={errorId} className="m3-banner-error stack-sm" role="alert">
          <span>{error}</span>
          <div className="diary-meal-actions">
            {errorDisabled && onOpenSettings ? (
              <button type="button" className="m3-btn-outlined" onClick={onOpenSettings}>
                Open Settings
              </button>
            ) : null}
            {canRetry ? (
              <button
                type="button"
                className="m3-btn-outlined"
                disabled={loading}
                onClick={() => {
                  void runSearch(query);
                }}
              >
                Retry
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {warnings.map((warning) => (
        <output key={`${warning.provider}-${warning.code}`} className="m3-banner-warning">
          {getPublicDatasetProviderLabel(warning.provider)}: {warning.message}
          {warning.retryAfterSeconds !== undefined
            ? ` (Retry in ${warning.retryAfterSeconds}s.)`
            : ""}
        </output>
      ))}

      {!loading && !error && hasSearched && results.length === 0 ? (
        <output className="muted-text">
          No matching foods found for &ldquo;{searchedQuery}&rdquo;.
        </output>
      ) : null}

      {results.length > 0 ? (
        <>
          <output className="muted-text">
            Showing {results.length} {results.length === 1 ? "result" : "results"} for &ldquo;
            {searchedQuery}&rdquo;.
          </output>
          <ul className="saved-foods-list stack-sm">
            {results.map((candidate) => {
              const key = `${candidate.provider}:${candidate.externalId}`;
              return (
                <li key={key} className="m3-card stack-sm public-food-result-item">
                  <div className="saved-food-card-header">
                    <div className="stack-xs saved-food-card-title">
                      <strong>{candidate.name}</strong>
                      {candidate.brand ? (
                        <span className="muted-text">{candidate.brand}</span>
                      ) : null}
                      <span className="muted-text diary-tabular">
                        P {candidate.proteinG}g · C {candidate.carbsG}g · F {candidate.fatG}g
                      </span>
                    </div>
                    <strong className="diary-tabular">
                      {candidate.kcal} kcal / 100 {candidate.referenceUnit}
                    </strong>
                  </div>

                  <div className="diary-chip-row">
                    <span className="m3-chip m3-chip-wrap">
                      {getPublicDatasetProviderLabel(candidate.provider)}
                    </span>
                    {candidate.defaultServingAmount !== null ? (
                      <span className="m3-chip m3-chip-wrap diary-tabular">
                        Serving: {candidate.defaultServingAmount} {candidate.referenceUnit}
                        {candidate.defaultServingLabel ? ` (${candidate.defaultServingLabel})` : ""}
                      </span>
                    ) : null}
                    {candidate.incompleteMacros ? (
                      <span className="m3-chip m3-chip-warning m3-chip-wrap">
                        Incomplete macros
                      </span>
                    ) : null}
                    {candidate.macroConsistency.hasWarning ? (
                      <span className="m3-chip m3-chip-warning m3-chip-wrap">Macro check</span>
                    ) : null}
                  </div>

                  <div>
                    <button
                      type="button"
                      className="m3-btn-tonal"
                      aria-label={`${actionLabel} ${candidate.name}`}
                      onClick={() => onSelectCandidate(candidate)}
                    >
                      {actionLabel}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </section>
  );
}
