import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  CreateHydrationRequestSchema,
  HYDRATION_AMOUNT_MAX_ML,
  HYDRATION_AMOUNT_MIN_ML,
  HYDRATION_FIELDS,
  UpdateHydrationRequestSchema,
  extractHydrationFieldErrors,
  normalizeCreateHydrationPayload,
  normalizeUpdateHydrationPayload,
  type HydrationEntry,
  type HydrationField,
  type HydrationFieldErrors,
  type HydrationSource,
} from "../../shared/hydration.ts";
import { formatLocalTime, isValidIsoDate } from "../../shared/nutrition.ts";
import { ApiError } from "../data/apiError.ts";
import type { DataRepository } from "../data/repository.ts";
import { parseStrictInteger } from "./numberParsing.ts";

export interface FailedQuickAddState {
  amountMl: number;
  entryDate: string;
  clientRequestId: string;
}

export interface PendingQuickAddState {
  amountMl: number;
  entryDate: string;
}

export interface HydrationCardProps {
  date: string;
  entries: HydrationEntry[];
  totalWaterMl: number;
  waterTargetMl: number;
  timeZone: string;
  repository: DataRepository;
  quickAddPending: PendingQuickAddState | null;
  failedQuickAdd: FailedQuickAddState | null;
  onQuickAdd: (amountMl: number) => Promise<void>;
  onRetryQuickAdd: () => Promise<void>;
  onDismissFailedQuickAdd: () => void;
  getNavSeq: () => number;
  onHydrationCreated: (created: HydrationEntry, originDate: string, originNavSeq: number) => void;
  onHydrationUpdated: (updated: HydrationEntry, originDate: string, originNavSeq: number) => void;
  onHydrationDeleted: (deleted: HydrationEntry, originDate: string, originNavSeq: number) => void;
  onUnauthorized?: () => void;
}

const QUICK_ADD_AMOUNTS = [250, 500] as const;

const SOURCE_LABELS: Partial<Record<HydrationSource, string>> = {
  quick_add: "Quick add",
  estimated: "Estimated",
};

const HYDRATION_FIELD_SET: ReadonlySet<string> = new Set<string>(HYDRATION_FIELDS);

function mapServerHydrationFieldErrors(error: ApiError): HydrationFieldErrors {
  const mapped: HydrationFieldErrors = {};
  if (!error.fieldErrors) {
    return mapped;
  }
  for (const [key, message] of Object.entries(error.fieldErrors)) {
    if (HYDRATION_FIELD_SET.has(key) && message) {
      mapped[key as HydrationField] = message;
    }
  }
  return mapped;
}

function buildEntryActionLabel(
  action: "Edit" | "Delete",
  amountMl: number,
  localTime: string,
  index: number,
): string {
  const timePart = localTime ? ` logged at ${localTime}` : "";
  return `${action} ${amountMl} ml entry${timePart} (#${index + 1})`;
}

export function HydrationCard({
  date,
  entries,
  totalWaterMl,
  waterTargetMl,
  timeZone,
  repository,
  quickAddPending,
  failedQuickAdd,
  onQuickAdd,
  onRetryQuickAdd,
  onDismissFailedQuickAdd,
  getNavSeq,
  onHydrationCreated,
  onHydrationUpdated,
  onHydrationDeleted,
  onUnauthorized,
}: HydrationCardProps) {
  const [listExpanded, setListExpanded] = useState(false);

  if (entries.length === 0 && listExpanded) {
    setListExpanded(false);
  }

  const [customOpen, setCustomOpen] = useState(false);
  const [customAmount, setCustomAmount] = useState("250");
  const [customDate, setCustomDate] = useState(date);
  const [customFieldErrors, setCustomFieldErrors] = useState<HydrationFieldErrors>({});
  const [customError, setCustomError] = useState<string | null>(null);
  const [customCanRetry, setCustomCanRetry] = useState(false);
  const [customSubmitting, setCustomSubmitting] = useState(false);
  const pendingCustomRequestIdRef = useRef<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editAmount, setEditAmount] = useState("");
  const [editDate, setEditDate] = useState(date);
  const [editFieldErrors, setEditFieldErrors] = useState<HydrationFieldErrors>({});
  const [editError, setEditError] = useState<string | null>(null);
  const [editCanRetry, setEditCanRetry] = useState(false);
  const [editSubmitting, setEditSubmitting] = useState(false);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<{ id: string; message: string } | null>(null);

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isListExpanded = listExpanded && entries.length > 0;
  const quickAddBusy = quickAddPending !== null;

  function canUpdateLocalState(originNavSeq: number): boolean {
    return mountedRef.current && getNavSeq() === originNavSeq;
  }

  function handleOpenCustomForm() {
    pendingCustomRequestIdRef.current = crypto.randomUUID();
    setCustomAmount("250");
    setCustomDate(date);
    setCustomFieldErrors({});
    setCustomError(null);
    setCustomCanRetry(false);
    setCustomOpen(true);
  }

  function handleCloseCustomForm() {
    setCustomOpen(false);
    setCustomFieldErrors({});
    setCustomError(null);
    setCustomCanRetry(false);
    pendingCustomRequestIdRef.current = null;
  }

  function handleCustomFieldChange(field: "amountMl" | "entryDate", value: string) {
    pendingCustomRequestIdRef.current = crypto.randomUUID();
    if (field === "amountMl") {
      setCustomAmount(value);
    } else {
      setCustomDate(value);
    }
    setCustomError(null);
    setCustomCanRetry(false);
    if (field in customFieldErrors) {
      setCustomFieldErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
  }

  async function handleSubmitCustom(event?: FormEvent<HTMLFormElement>): Promise<void> {
    event?.preventDefault();
    if (customSubmitting) {
      return;
    }

    setCustomError(null);
    setCustomCanRetry(false);

    const parsedAmount = parseStrictInteger(customAmount, "Amount");
    const clientErrors: HydrationFieldErrors = {};
    if (parsedAmount.error) {
      clientErrors.amountMl = parsedAmount.error;
    } else if (
      parsedAmount.value !== undefined &&
      (parsedAmount.value < HYDRATION_AMOUNT_MIN_ML || parsedAmount.value > HYDRATION_AMOUNT_MAX_ML)
    ) {
      clientErrors.amountMl = `Amount must be between ${HYDRATION_AMOUNT_MIN_ML} and ${HYDRATION_AMOUNT_MAX_ML} ml.`;
    }
    if (!isValidIsoDate(customDate)) {
      clientErrors.entryDate = "Enter a valid calendar date in YYYY-MM-DD format.";
    }

    if (Object.keys(clientErrors).length > 0) {
      setCustomFieldErrors(clientErrors);
      setCustomError(clientErrors.amountMl ?? clientErrors.entryDate ?? "Invalid hydration entry.");
      return;
    }

    const clientRequestId = pendingCustomRequestIdRef.current ?? crypto.randomUUID();
    pendingCustomRequestIdRef.current = clientRequestId;

    const validated = CreateHydrationRequestSchema.safeParse({
      clientRequestId,
      entryDate: customDate,
      amountMl: parsedAmount.value,
      source: "manual",
    });
    if (!validated.success) {
      const formatted = extractHydrationFieldErrors(validated.error);
      setCustomFieldErrors(formatted.fieldErrors ?? {});
      setCustomError(formatted.error);
      return;
    }

    const originDate = date;
    const originNavSeq = getNavSeq();

    setCustomFieldErrors({});
    setCustomSubmitting(true);
    try {
      const created = await repository.createHydration(
        normalizeCreateHydrationPayload(validated.data),
      );
      onHydrationCreated(created, originDate, originNavSeq);

      if (!canUpdateLocalState(originNavSeq)) {
        return;
      }

      pendingCustomRequestIdRef.current = null;
      setCustomOpen(false);
      setCustomCanRetry(false);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
        onUnauthorized();
        return;
      }
      if (!canUpdateLocalState(originNavSeq)) {
        return;
      }
      if (error instanceof ApiError && error.status === 400) {
        setCustomFieldErrors(mapServerHydrationFieldErrors(error));
        setCustomError(error.message);
        setCustomCanRetry(false);
      } else {
        // Keep pendingCustomRequestIdRef intact so Retry replays the exact same key.
        setCustomError("Unable to save hydration entry. Check your connection and retry.");
        setCustomCanRetry(true);
      }
    } finally {
      if (canUpdateLocalState(originNavSeq)) {
        setCustomSubmitting(false);
      }
    }
  }

  function handleStartEdit(entry: HydrationEntry) {
    setEditingId(entry.id);
    setEditAmount(String(entry.amountMl));
    setEditDate(entry.entryDate);
    setEditFieldErrors({});
    setEditError(null);
    setEditCanRetry(false);
    setConfirmDeleteId(null);
    setDeleteError(null);
  }

  function handleCancelEdit() {
    setEditingId(null);
    setEditAmount("");
    setEditDate(date);
    setEditFieldErrors({});
    setEditError(null);
    setEditCanRetry(false);
  }

  function handleEditFieldChange(field: "amountMl" | "entryDate", value: string) {
    if (field === "amountMl") {
      setEditAmount(value);
    } else {
      setEditDate(value);
    }
    setEditError(null);
    setEditCanRetry(false);
    if (field in editFieldErrors) {
      setEditFieldErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
  }

  async function handleSubmitEdit(
    entryId: string,
    event?: FormEvent<HTMLFormElement>,
  ): Promise<void> {
    event?.preventDefault();
    if (editSubmitting) {
      return;
    }

    setEditError(null);
    setEditCanRetry(false);

    const parsedAmount = parseStrictInteger(editAmount, "Amount");
    const clientErrors: HydrationFieldErrors = {};
    if (parsedAmount.error) {
      clientErrors.amountMl = parsedAmount.error;
    } else if (
      parsedAmount.value !== undefined &&
      (parsedAmount.value < HYDRATION_AMOUNT_MIN_ML || parsedAmount.value > HYDRATION_AMOUNT_MAX_ML)
    ) {
      clientErrors.amountMl = `Amount must be between ${HYDRATION_AMOUNT_MIN_ML} and ${HYDRATION_AMOUNT_MAX_ML} ml.`;
    }
    if (!isValidIsoDate(editDate)) {
      clientErrors.entryDate = "Enter a valid calendar date in YYYY-MM-DD format.";
    }

    if (Object.keys(clientErrors).length > 0) {
      setEditFieldErrors(clientErrors);
      setEditError(clientErrors.amountMl ?? clientErrors.entryDate ?? "Invalid hydration entry.");
      return;
    }

    const validated = UpdateHydrationRequestSchema.safeParse({
      amountMl: parsedAmount.value,
      entryDate: editDate,
    });
    if (!validated.success) {
      const formatted = extractHydrationFieldErrors(validated.error);
      setEditFieldErrors(formatted.fieldErrors ?? {});
      setEditError(formatted.error);
      return;
    }

    const originDate = date;
    const originNavSeq = getNavSeq();

    setEditFieldErrors({});
    setEditSubmitting(true);
    try {
      const updated = await repository.updateHydration(
        entryId,
        normalizeUpdateHydrationPayload(validated.data),
      );
      onHydrationUpdated(updated, originDate, originNavSeq);

      if (!canUpdateLocalState(originNavSeq)) {
        return;
      }

      setEditingId(null);
      setEditCanRetry(false);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
        onUnauthorized();
        return;
      }
      if (!canUpdateLocalState(originNavSeq)) {
        return;
      }
      if (error instanceof ApiError && error.status === 400) {
        setEditFieldErrors(mapServerHydrationFieldErrors(error));
        setEditError(error.message);
        setEditCanRetry(false);
      } else {
        setEditError("Unable to update hydration entry. Check your connection and retry.");
        setEditCanRetry(true);
      }
    } finally {
      if (canUpdateLocalState(originNavSeq)) {
        setEditSubmitting(false);
      }
    }
  }

  async function handleConfirmDelete(entry: HydrationEntry): Promise<void> {
    if (deletingId) {
      return;
    }

    const originDate = date;
    const originNavSeq = getNavSeq();

    setDeletingId(entry.id);
    setDeleteError(null);
    try {
      await repository.deleteHydration(entry.id);
      onHydrationDeleted(entry, originDate, originNavSeq);

      if (!canUpdateLocalState(originNavSeq)) {
        return;
      }

      setConfirmDeleteId(null);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
        onUnauthorized();
        return;
      }
      if (!canUpdateLocalState(originNavSeq)) {
        return;
      }
      setDeleteError({
        id: entry.id,
        message: "Unable to delete hydration entry. Check your connection and retry.",
      });
    } finally {
      if (canUpdateLocalState(originNavSeq)) {
        setDeletingId(null);
      }
    }
  }

  const hasTarget = waterTargetMl > 0;
  const waterPercent = hasTarget ? Math.round((totalWaterMl / waterTargetMl) * 100) : 0;
  const waterDelta = hasTarget ? waterTargetMl - totalWaterMl : 0;
  const listId = `hydration-entries-${date}`;

  return (
    <section className="m3-card stack-md" aria-labelledby="diary-hydration-heading">
      <div className="row-between">
        <div className="stack-xs">
          <h2 id="diary-hydration-heading" className="section-title">
            Hydration
          </h2>
          <div className="hydration-header-meta">
            <span className="hydration-value">
              {hasTarget ? `${totalWaterMl} / ${waterTargetMl} ml` : `${totalWaterMl} ml logged`}
            </span>
          </div>
          <span className="muted-text">
            {!hasTarget
              ? "Hydration goal disabled in Settings"
              : waterDelta > 0
                ? `${waterDelta} ml remaining`
                : waterDelta === 0
                  ? "Daily goal reached"
                  : `${Math.abs(waterDelta)} ml above target`}
          </span>
        </div>
        <span className="m3-chip">{hasTarget ? `${waterPercent}%` : "No daily target"}</span>
      </div>

      {hasTarget ? (
        <progress
          className="m3-progress m3-progress-water"
          aria-label="Daily hydration progress"
          aria-valuetext={`${totalWaterMl} of ${waterTargetMl} ml (${waterPercent}%)`}
          value={Math.min(totalWaterMl, waterTargetMl)}
          max={waterTargetMl}
        />
      ) : null}

      <div className="hydration-actions">
        {QUICK_ADD_AMOUNTS.map((amount) => (
          <button
            key={amount}
            type="button"
            className="m3-btn-tonal"
            disabled={quickAddBusy}
            onClick={() => {
              void onQuickAdd(amount);
            }}
          >
            {quickAddPending?.amountMl === amount && quickAddPending.entryDate === date
              ? `Adding ${amount} ml...`
              : `+${amount} ml`}
          </button>
        ))}

        {!customOpen ? (
          <button type="button" className="m3-btn-outlined" onClick={handleOpenCustomForm}>
            Custom amount
          </button>
        ) : null}
      </div>

      {failedQuickAdd ? (
        <div className="m3-banner-error stack-sm" role="alert">
          <span>Unable to add {failedQuickAdd.amountMl} ml. Check your connection and retry.</span>
          <div className="hydration-actions">
            <button
              type="button"
              className="m3-btn-outlined"
              disabled={quickAddBusy}
              onClick={() => {
                void onRetryQuickAdd();
              }}
            >
              Retry +{failedQuickAdd.amountMl} ml
            </button>
            <button
              type="button"
              className="m3-btn-outlined"
              disabled={quickAddBusy}
              onClick={onDismissFailedQuickAdd}
            >
              Dismiss
            </button>
          </div>
        </div>
      ) : null}

      {customOpen ? (
        <form
          className="m3-card-tonal stack-md"
          noValidate
          onSubmit={(event) => {
            void handleSubmitCustom(event);
          }}
        >
          <h3 className="section-title">Add custom hydration</h3>
          <div className="form-grid-macros">
            <div className="stack-sm">
              <label htmlFor="custom-hydration-amount" className="field-label">
                Amount (ml)
              </label>
              <input
                id="custom-hydration-amount"
                type="text"
                inputMode="numeric"
                className="m3-input"
                value={customAmount}
                onChange={(event) => handleCustomFieldChange("amountMl", event.target.value)}
                disabled={customSubmitting}
                aria-invalid={Boolean(customFieldErrors.amountMl) || undefined}
                aria-describedby={
                  customFieldErrors.amountMl ? "custom-hydration-amount-error" : undefined
                }
              />
              {customFieldErrors.amountMl ? (
                <span id="custom-hydration-amount-error" className="field-error" role="alert">
                  {customFieldErrors.amountMl}
                </span>
              ) : null}
            </div>

            <div className="stack-sm">
              <label htmlFor="custom-hydration-date" className="field-label">
                Hydration date
              </label>
              <input
                id="custom-hydration-date"
                type="date"
                className="m3-input m3-select"
                value={customDate}
                onChange={(event) => handleCustomFieldChange("entryDate", event.target.value)}
                disabled={customSubmitting}
                aria-invalid={Boolean(customFieldErrors.entryDate) || undefined}
                aria-describedby={
                  customFieldErrors.entryDate ? "custom-hydration-date-error" : undefined
                }
              />
              {customFieldErrors.entryDate ? (
                <span id="custom-hydration-date-error" className="field-error" role="alert">
                  {customFieldErrors.entryDate}
                </span>
              ) : null}
            </div>
          </div>

          {customError && !customFieldErrors.amountMl && !customFieldErrors.entryDate ? (
            <div className="m3-banner-error stack-sm" role="alert">
              <span>{customError}</span>
              {customCanRetry ? (
                <div>
                  <button
                    type="button"
                    className="m3-btn-outlined"
                    disabled={customSubmitting}
                    onClick={() => {
                      void handleSubmitCustom();
                    }}
                  >
                    Retry
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="diary-meal-actions">
            <button type="submit" className="m3-btn-filled" disabled={customSubmitting}>
              {customSubmitting ? "Saving..." : "Save hydration"}
            </button>
            <button
              type="button"
              className="m3-btn-outlined"
              disabled={customSubmitting}
              onClick={handleCloseCustomForm}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}

      {entries.length === 0 ? (
        <p className="muted-text">No Hydration Entries logged for {date}.</p>
      ) : (
        <div className="stack-sm">
          <div>
            <button
              type="button"
              className="m3-btn-outlined"
              aria-expanded={isListExpanded}
              aria-controls={isListExpanded ? listId : undefined}
              onClick={() => setListExpanded((prev) => !prev)}
            >
              {isListExpanded
                ? `Hide entries (${entries.length})`
                : `Show entries (${entries.length})`}
            </button>
          </div>

          {isListExpanded ? (
            <ul id={listId} className="hydration-list stack-sm">
              {entries.map((entry, index) => {
                const isEditing = editingId === entry.id;
                const isConfirmingDelete = confirmDeleteId === entry.id;
                const isDeleting = deletingId === entry.id;
                const itemDeleteError = deleteError?.id === entry.id ? deleteError.message : null;
                const localTime = formatLocalTime(entry.loggedAt, timeZone);
                const sourceLabel = SOURCE_LABELS[entry.source];
                const editLabel = buildEntryActionLabel("Edit", entry.amountMl, localTime, index);
                const deleteLabel = buildEntryActionLabel(
                  "Delete",
                  entry.amountMl,
                  localTime,
                  index,
                );

                return (
                  <li key={entry.id} className="m3-card-tonal hydration-item stack-sm">
                    {isEditing ? (
                      <form
                        className="stack-md"
                        noValidate
                        onSubmit={(event) => {
                          void handleSubmitEdit(entry.id, event);
                        }}
                      >
                        <div className="form-grid-macros">
                          <div className="stack-sm">
                            <label
                              htmlFor={`edit-hydration-amount-${entry.id}`}
                              className="field-label"
                            >
                              Amount (ml)
                            </label>
                            <input
                              id={`edit-hydration-amount-${entry.id}`}
                              type="text"
                              inputMode="numeric"
                              className="m3-input"
                              value={editAmount}
                              onChange={(event) =>
                                handleEditFieldChange("amountMl", event.target.value)
                              }
                              disabled={editSubmitting}
                              aria-invalid={Boolean(editFieldErrors.amountMl) || undefined}
                              aria-describedby={
                                editFieldErrors.amountMl
                                  ? `edit-hydration-amount-error-${entry.id}`
                                  : undefined
                              }
                            />
                            {editFieldErrors.amountMl ? (
                              <span
                                id={`edit-hydration-amount-error-${entry.id}`}
                                className="field-error"
                                role="alert"
                              >
                                {editFieldErrors.amountMl}
                              </span>
                            ) : null}
                          </div>

                          <div className="stack-sm">
                            <label
                              htmlFor={`edit-hydration-date-${entry.id}`}
                              className="field-label"
                            >
                              Hydration date
                            </label>
                            <input
                              id={`edit-hydration-date-${entry.id}`}
                              type="date"
                              className="m3-input m3-select"
                              value={editDate}
                              onChange={(event) =>
                                handleEditFieldChange("entryDate", event.target.value)
                              }
                              disabled={editSubmitting}
                              aria-invalid={Boolean(editFieldErrors.entryDate) || undefined}
                              aria-describedby={
                                editFieldErrors.entryDate
                                  ? `edit-hydration-date-error-${entry.id}`
                                  : undefined
                              }
                            />
                            {editFieldErrors.entryDate ? (
                              <span
                                id={`edit-hydration-date-error-${entry.id}`}
                                className="field-error"
                                role="alert"
                              >
                                {editFieldErrors.entryDate}
                              </span>
                            ) : null}
                          </div>
                        </div>

                        {editError && !editFieldErrors.amountMl && !editFieldErrors.entryDate ? (
                          <div className="m3-banner-error stack-sm" role="alert">
                            <span>{editError}</span>
                            {editCanRetry ? (
                              <div>
                                <button
                                  type="button"
                                  className="m3-btn-outlined"
                                  disabled={editSubmitting}
                                  onClick={() => {
                                    void handleSubmitEdit(entry.id);
                                  }}
                                >
                                  Retry
                                </button>
                              </div>
                            ) : null}
                          </div>
                        ) : null}

                        <div className="diary-meal-actions">
                          <button type="submit" className="m3-btn-filled" disabled={editSubmitting}>
                            {editSubmitting ? "Saving..." : "Save changes"}
                          </button>
                          <button
                            type="button"
                            className="m3-btn-outlined"
                            disabled={editSubmitting}
                            onClick={handleCancelEdit}
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : (
                      <>
                        <div className="row-between">
                          <div className="stack-xs">
                            <strong className="diary-tabular">{entry.amountMl} ml</strong>
                            <span className="muted-text diary-tabular">
                              {localTime || entry.entryDate}
                            </span>
                          </div>
                          {sourceLabel ? <span className="m3-chip">{sourceLabel}</span> : null}
                        </div>

                        {itemDeleteError ? (
                          <div className="m3-banner-error stack-sm" role="alert">
                            <span>{itemDeleteError}</span>
                            <div>
                              <button
                                type="button"
                                className="m3-btn-outlined"
                                disabled={isDeleting}
                                onClick={() => {
                                  void handleConfirmDelete(entry);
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
                                  void handleConfirmDelete(entry);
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
                                aria-label={editLabel}
                                onClick={() => handleStartEdit(entry)}
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                className="m3-btn-outlined m3-btn-danger-outlined"
                                aria-label={deleteLabel}
                                onClick={() => {
                                  setConfirmDeleteId(entry.id);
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
          ) : null}
        </div>
      )}
    </section>
  );
}
