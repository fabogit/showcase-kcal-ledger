import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  UpdateSettingsRequestSchema,
  extractSettingsFieldErrors,
  type EstimationMode,
  type SettingsField,
  type SettingsFieldErrors,
  type UserSettings,
} from "../../shared/settings.ts";
import {
  getSupportedTimeZones,
  groupTimeZonesByRegion,
  normalizeBrowserTimeZone,
} from "../../shared/timezone.ts";
import { ApiError } from "../data/apiError.ts";
import type { DataRepository } from "../data/repository.ts";

export interface SettingsViewProps {
  repository: DataRepository;
  loggingOut: boolean;
  onLogout: () => Promise<void>;
  onUnauthorized?: () => void;
}

interface SettingsFormState {
  dailyKcalTarget: string;
  dailyProteinTargetG: string;
  dailyCarbsTargetG: string;
  dailyFatTargetG: string;
  dailyWaterTargetMl: string;
  timezone: string;
  defaultEstimationMode: EstimationMode;
}

const ESTIMATION_MODE_OPTIONS: ReadonlyArray<{
  value: EstimationMode;
  label: string;
  description: string;
}> = [
  {
    value: "hybrid",
    label: "Hybrid",
    description: "Matches Saved Foods locally first, then drafts with AI and manual fallback.",
  },
  {
    value: "ai_only",
    label: "AI only",
    description: "Always sends free-text meal descriptions to AI draft estimation.",
  },
  {
    value: "manual",
    label: "Manual",
    description: "Bypasses AI entirely so you enter calories and macros directly.",
  },
];

const STRICT_INTEGER_PATTERN = /^-?\d+$/;
const STRICT_NUMBER_PATTERN = /^-?(?:\d+\.?\d*|\.\d+)$/;

function settingsToFormState(settings: UserSettings): SettingsFormState {
  return {
    dailyKcalTarget: String(settings.dailyKcalTarget),
    dailyProteinTargetG: String(settings.dailyProteinTargetG),
    dailyCarbsTargetG: String(settings.dailyCarbsTargetG),
    dailyFatTargetG: String(settings.dailyFatTargetG),
    dailyWaterTargetMl: String(settings.dailyWaterTargetMl),
    timezone: settings.timezone,
    defaultEstimationMode: settings.defaultEstimationMode,
  };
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
    return {
      error: `Enter a valid number using a dot for decimals, e.g. 150.5.`,
    };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return {
      error: `Enter a valid number using a dot for decimals, e.g. 150.5.`,
    };
  }
  return { value };
}

function formatSavedTimestamp(isoTimestamp: string): string {
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) {
    return isoTimestamp;
  }
  return parsed.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function mapServerFieldErrors(error: ApiError): SettingsFieldErrors {
  const mapped: SettingsFieldErrors = {};
  if (!error.fieldErrors) {
    return mapped;
  }
  const allowed: ReadonlySet<string> = new Set<SettingsField>([
    "dailyKcalTarget",
    "dailyProteinTargetG",
    "dailyCarbsTargetG",
    "dailyFatTargetG",
    "dailyWaterTargetMl",
    "timezone",
    "defaultEstimationMode",
  ]);
  for (const [key, message] of Object.entries(error.fieldErrors)) {
    if (allowed.has(key) && message) {
      mapped[key as SettingsField] = message;
    }
  }
  return mapped;
}

export function SettingsView({
  repository,
  loggingOut,
  onLogout,
  onUnauthorized,
}: SettingsViewProps) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [persistedSettings, setPersistedSettings] = useState<UserSettings | null>(null);
  const [form, setForm] = useState<SettingsFormState | null>(null);
  const [timeZoneFilter, setTimeZoneFilter] = useState("");
  const [timeZoneNotice, setTimeZoneNotice] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<SettingsFieldErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const allTimeZones = useMemo(() => getSupportedTimeZones(), []);

  useEffect(() => {
    let active = true;

    repository
      .getSettings()
      .then((loaded) => {
        if (!active) {
          return;
        }
        setPersistedSettings(loaded);
        setForm(settingsToFormState(loaded));
        setLoadError(null);
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (!active) {
          return;
        }
        if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
          onUnauthorized();
          return;
        }
        setLoadError("Unable to load Daily Targets. Check your connection and retry.");
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [repository, loadAttempt, onUnauthorized]);

  const timeZoneGroups = useMemo(() => {
    const query = timeZoneFilter.trim().toLowerCase();
    const filtered = query
      ? allTimeZones.filter((zone) => {
          const lower = zone.toLowerCase();
          return lower.includes(query) || lower.replaceAll("_", " ").includes(query);
        })
      : allTimeZones;

    const extraZones: string[] = [];
    if (persistedSettings?.timezone) {
      extraZones.push(persistedSettings.timezone);
    }
    if (form?.timezone) {
      extraZones.push(form.timezone);
    }

    return groupTimeZonesByRegion(filtered, extraZones);
  }, [allTimeZones, timeZoneFilter, persistedSettings, form]);

  function updateField<K extends keyof SettingsFormState>(field: K, value: SettingsFormState[K]) {
    setForm((prev) => (prev ? { ...prev, [field]: value } : prev));
    setSaveSuccess(null);
    setSubmitError(null);
    if (field in fieldErrors) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
    if (field === "timezone") {
      setTimeZoneNotice(null);
    }
  }

  function handleRetryLoad() {
    setLoading(true);
    setLoadError(null);
    setLoadAttempt((prev) => prev + 1);
  }

  function handleUseBrowserTimeZone() {
    if (!form) {
      return;
    }
    let detected = "";
    try {
      detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      setTimeZoneNotice(
        "Unable to detect your browser time zone. Select one from the list instead.",
      );
      return;
    }

    const normalized = normalizeBrowserTimeZone(detected);
    if (!normalized) {
      setTimeZoneNotice(
        `Browser time zone "${detected || "unknown"}" is not in the supported canonical list. Select a zone from the list instead.`,
      );
      return;
    }

    updateField("timezone", normalized);
    setTimeZoneFilter("");
    if (normalized !== detected) {
      setTimeZoneNotice(`Matched browser time zone "${detected}" to canonical "${normalized}".`);
    } else {
      setTimeZoneNotice(`Selected browser time zone "${normalized}".`);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!form || saving) {
      return;
    }

    setSaveSuccess(null);
    setSubmitError(null);

    const parsedKcal = parseStrictInteger(form.dailyKcalTarget, "Daily calories");
    const parsedProtein = parseStrictNumber(form.dailyProteinTargetG, "Protein target");
    const parsedCarbs = parseStrictNumber(form.dailyCarbsTargetG, "Carbs target");
    const parsedFat = parseStrictNumber(form.dailyFatTargetG, "Fat target");
    const parsedWater = parseStrictInteger(form.dailyWaterTargetMl, "Hydration target");

    const clientErrors: SettingsFieldErrors = {};
    if (parsedKcal.error) clientErrors.dailyKcalTarget = parsedKcal.error;
    if (parsedProtein.error) clientErrors.dailyProteinTargetG = parsedProtein.error;
    if (parsedCarbs.error) clientErrors.dailyCarbsTargetG = parsedCarbs.error;
    if (parsedFat.error) clientErrors.dailyFatTargetG = parsedFat.error;
    if (parsedWater.error) clientErrors.dailyWaterTargetMl = parsedWater.error;

    if (Object.keys(clientErrors).length > 0) {
      setFieldErrors(clientErrors);
      setSubmitError("Fix the highlighted fields before saving.");
      return;
    }

    const candidatePayload = {
      dailyKcalTarget: parsedKcal.value as number,
      dailyProteinTargetG: parsedProtein.value as number,
      dailyCarbsTargetG: parsedCarbs.value as number,
      dailyFatTargetG: parsedFat.value as number,
      dailyWaterTargetMl: parsedWater.value as number,
      timezone: form.timezone,
      defaultEstimationMode: form.defaultEstimationMode,
    };

    const schemaResult = UpdateSettingsRequestSchema.safeParse(candidatePayload);
    let payloadToSend = candidatePayload;

    if (!schemaResult.success) {
      const formatted = extractSettingsFieldErrors(schemaResult.error);
      const errorKeys = Object.keys(formatted.fieldErrors ?? {});
      const isOnlyUnchangedPersistedTimeZone =
        errorKeys.length === 1 &&
        errorKeys[0] === "timezone" &&
        form.timezone.length > 0 &&
        form.timezone === persistedSettings?.timezone;

      if (!isOnlyUnchangedPersistedTimeZone) {
        setFieldErrors(formatted.fieldErrors ?? {});
        setSubmitError(formatted.error);
        return;
      }
    } else {
      payloadToSend = schemaResult.data;
    }

    setFieldErrors({});
    setSaving(true);
    try {
      const saved = await repository.updateSettings(payloadToSend);
      setPersistedSettings(saved);
      setForm(settingsToFormState(saved));
      setSaveSuccess("Daily targets saved.");
      setTimeZoneNotice(null);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401 && onUnauthorized) {
        onUnauthorized();
        return;
      }
      if (error instanceof ApiError && error.status === 400) {
        const serverFieldErrors = mapServerFieldErrors(error);
        setFieldErrors(serverFieldErrors);
        setSubmitError(error.message);
      } else {
        setSubmitError("Unable to save Daily Targets. Check your connection and retry.");
      }
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <section className="m3-card" aria-busy="true">
        <output className="muted-text">Loading Daily Targets...</output>
      </section>
    );
  }

  if (loadError || !form || !persistedSettings) {
    return (
      <section className="m3-card stack-md" aria-labelledby="settings-heading">
        <h2 id="settings-heading" className="section-title">
          Settings
        </h2>
        <div className="m3-banner-error stack-sm" role="alert">
          <span>{loadError ?? "Unable to load Daily Targets."}</span>
          <div>
            <button type="button" className="m3-btn-outlined" onClick={handleRetryLoad}>
              Retry
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <div className="stack-md">
      <section className="m3-card stack-md" aria-labelledby="settings-targets-heading">
        <div className="stack-sm">
          <div className="row-between">
            <h2 id="settings-targets-heading" className="section-title">
              Daily Targets
            </h2>
          </div>
          <p className="muted-text">
            {persistedSettings.updatedAt
              ? `Last saved: ${formatSavedTimestamp(persistedSettings.updatedAt)}`
              : "Using default targets (not yet saved)."}
          </p>
        </div>

        <form
          className="stack-md"
          noValidate
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
        >
          <div className="stack-sm">
            <label htmlFor="settings-kcal" className="field-label">
              Daily calories (kcal)
            </label>
            <input
              id="settings-kcal"
              name="dailyKcalTarget"
              type="text"
              inputMode="numeric"
              className="m3-input"
              value={form.dailyKcalTarget}
              onChange={(event) => updateField("dailyKcalTarget", event.target.value)}
              disabled={saving}
              aria-invalid={Boolean(fieldErrors.dailyKcalTarget) || undefined}
              aria-describedby={fieldErrors.dailyKcalTarget ? "settings-kcal-error" : undefined}
            />
            {fieldErrors.dailyKcalTarget ? (
              <span id="settings-kcal-error" className="field-error" role="alert">
                {fieldErrors.dailyKcalTarget}
              </span>
            ) : null}
          </div>

          <div className="form-grid-macros">
            <div className="stack-sm">
              <label htmlFor="settings-protein" className="field-label">
                Protein target (g)
              </label>
              <input
                id="settings-protein"
                name="dailyProteinTargetG"
                type="text"
                inputMode="decimal"
                className="m3-input"
                value={form.dailyProteinTargetG}
                onChange={(event) => updateField("dailyProteinTargetG", event.target.value)}
                disabled={saving}
                aria-invalid={Boolean(fieldErrors.dailyProteinTargetG) || undefined}
                aria-describedby={
                  fieldErrors.dailyProteinTargetG ? "settings-protein-error" : undefined
                }
              />
              {fieldErrors.dailyProteinTargetG ? (
                <span id="settings-protein-error" className="field-error" role="alert">
                  {fieldErrors.dailyProteinTargetG}
                </span>
              ) : null}
            </div>

            <div className="stack-sm">
              <label htmlFor="settings-carbs" className="field-label">
                Carbs target (g)
              </label>
              <input
                id="settings-carbs"
                name="dailyCarbsTargetG"
                type="text"
                inputMode="decimal"
                className="m3-input"
                value={form.dailyCarbsTargetG}
                onChange={(event) => updateField("dailyCarbsTargetG", event.target.value)}
                disabled={saving}
                aria-invalid={Boolean(fieldErrors.dailyCarbsTargetG) || undefined}
                aria-describedby={
                  fieldErrors.dailyCarbsTargetG ? "settings-carbs-error" : undefined
                }
              />
              {fieldErrors.dailyCarbsTargetG ? (
                <span id="settings-carbs-error" className="field-error" role="alert">
                  {fieldErrors.dailyCarbsTargetG}
                </span>
              ) : null}
            </div>

            <div className="stack-sm">
              <label htmlFor="settings-fat" className="field-label">
                Fat target (g)
              </label>
              <input
                id="settings-fat"
                name="dailyFatTargetG"
                type="text"
                inputMode="decimal"
                className="m3-input"
                value={form.dailyFatTargetG}
                onChange={(event) => updateField("dailyFatTargetG", event.target.value)}
                disabled={saving}
                aria-invalid={Boolean(fieldErrors.dailyFatTargetG) || undefined}
                aria-describedby={fieldErrors.dailyFatTargetG ? "settings-fat-error" : undefined}
              />
              {fieldErrors.dailyFatTargetG ? (
                <span id="settings-fat-error" className="field-error" role="alert">
                  {fieldErrors.dailyFatTargetG}
                </span>
              ) : null}
            </div>
          </div>

          <div className="stack-sm">
            <label htmlFor="settings-water" className="field-label">
              Hydration target (ml)
            </label>
            <input
              id="settings-water"
              name="dailyWaterTargetMl"
              type="text"
              inputMode="numeric"
              className="m3-input"
              value={form.dailyWaterTargetMl}
              onChange={(event) => updateField("dailyWaterTargetMl", event.target.value)}
              disabled={saving}
              aria-invalid={Boolean(fieldErrors.dailyWaterTargetMl) || undefined}
              aria-describedby={
                fieldErrors.dailyWaterTargetMl ? "settings-water-error" : "settings-water-hint"
              }
            />
            {fieldErrors.dailyWaterTargetMl ? (
              <span id="settings-water-error" className="field-error" role="alert">
                {fieldErrors.dailyWaterTargetMl}
              </span>
            ) : (
              <span id="settings-water-hint" className="muted-text">
                Set to 0 ml to disable the daily hydration target.
              </span>
            )}
          </div>

          <hr className="m3-divider" />

          <div className="stack-sm">
            <label htmlFor="settings-timezone-filter" className="field-label">
              Filter time zones
            </label>
            <div className="m3-field-group">
              <input
                id="settings-timezone-filter"
                type="text"
                className="m3-input"
                value={timeZoneFilter}
                onChange={(event) => setTimeZoneFilter(event.target.value)}
                disabled={saving}
                placeholder="Search city or region, e.g. Rome"
              />
              <button
                type="button"
                className="m3-btn-outlined"
                onClick={handleUseBrowserTimeZone}
                disabled={saving}
              >
                Use browser time zone
              </button>
            </div>

            <label htmlFor="settings-timezone" className="field-label">
              Time zone
            </label>
            <select
              id="settings-timezone"
              name="timezone"
              className="m3-input m3-select"
              value={form.timezone}
              onChange={(event) => updateField("timezone", event.target.value)}
              disabled={saving}
              aria-invalid={Boolean(fieldErrors.timezone) || undefined}
              aria-describedby={fieldErrors.timezone ? "settings-timezone-error" : undefined}
            >
              {timeZoneGroups.map((group) => (
                <optgroup key={group.region} label={group.region}>
                  {group.zones.map((zone) => (
                    <option key={zone} value={zone}>
                      {zone}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            {fieldErrors.timezone ? (
              <span id="settings-timezone-error" className="field-error" role="alert">
                {fieldErrors.timezone}
              </span>
            ) : null}
            {timeZoneNotice ? <p className="muted-text">{timeZoneNotice}</p> : null}
          </div>

          <fieldset
            className="m3-fieldset"
            disabled={saving}
            aria-invalid={Boolean(fieldErrors.defaultEstimationMode) || undefined}
          >
            <legend className="field-label">Default Estimation Mode</legend>
            <div className="m3-radio-group">
              {ESTIMATION_MODE_OPTIONS.map((option) => {
                const inputId = `settings-mode-${option.value}`;
                const descId = `settings-mode-${option.value}-desc`;
                return (
                  <label key={option.value} htmlFor={inputId} className="m3-radio-option">
                    <input
                      id={inputId}
                      type="radio"
                      name="defaultEstimationMode"
                      value={option.value}
                      checked={form.defaultEstimationMode === option.value}
                      aria-describedby={descId}
                      onChange={() => updateField("defaultEstimationMode", option.value)}
                    />
                    <span className="stack-xs">
                      <strong>{option.label}</strong>{" "}
                      <span id={descId} className="muted-text">
                        {option.description}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
            {fieldErrors.defaultEstimationMode ? (
              <span className="field-error" role="alert">
                {fieldErrors.defaultEstimationMode}
              </span>
            ) : null}
          </fieldset>

          {submitError ? (
            <div className="m3-banner-error" role="alert">
              {submitError}
            </div>
          ) : null}

          {saveSuccess ? <output className="m3-banner-success">{saveSuccess}</output> : null}

          <div>
            <button type="submit" className="m3-btn-filled" disabled={saving}>
              {saving ? "Saving..." : "Save targets"}
            </button>
          </div>
        </form>
      </section>

      <section className="m3-card stack-sm" aria-labelledby="settings-session-heading">
        <h2 id="settings-session-heading" className="section-title">
          Owner Session
        </h2>
        <p className="muted-text">
          Clears the Owner session cookie on this device and returns to the unlock screen.
        </p>
        <div>
          <button
            type="button"
            className="m3-btn-outlined"
            disabled={loggingOut}
            onClick={() => {
              void onLogout();
            }}
          >
            {loggingOut ? "Logging out..." : "Log out of Owner session"}
          </button>
        </div>
      </section>
    </div>
  );
}
