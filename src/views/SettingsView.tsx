import { useEffect, useMemo, useState, type FormEvent } from "react";
import { DEFAULT_GEMINI_MODEL } from "../../shared/estimation.ts";
import {
  SETTINGS_FIELDS,
  UpdateSettingsRequestSchema,
  extractSettingsFieldErrors,
  normalizeSettingsPayload,
  type EstimationMode,
  type SettingsField,
  type SettingsFieldErrors,
  type UserSettings,
} from "../../shared/settings.ts";
import {
  getSupportedTimeZones,
  groupTimeZonesByRegion,
  isMappedCanonicalTimeZone,
  normalizeBrowserTimeZone,
} from "../../shared/timezone.ts";
import { ApiError } from "../data/apiError.ts";
import {
  clearDemoByokKey,
  getDemoByokKeyStatus,
  setDemoByokKey,
  type DemoByokKeyStatus,
} from "../data/demoByokKey.ts";
import type { DataRepository } from "../data/repository.ts";
import { parseStrictInteger, parseStrictNumber } from "./numberParsing.ts";

export interface SettingsViewProps {
  repository: DataRepository;
  loggingOut: boolean;
  onLogout: () => void | Promise<void>;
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
  enablePublicDatasets: boolean;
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

const SETTINGS_FIELD_SET: ReadonlySet<string> = new Set<string>(SETTINGS_FIELDS);

interface NumericTargetFieldProps {
  id: string;
  name: SettingsField;
  label: string;
  inputMode: "numeric" | "decimal";
  value: string;
  disabled: boolean;
  error?: string;
  hint?: string;
  onChange: (value: string) => void;
}

function NumericTargetField({
  id,
  name,
  label,
  inputMode,
  value,
  disabled,
  error,
  hint,
  onChange,
}: NumericTargetFieldProps) {
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  return (
    <div className="stack-sm">
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      <input
        id={id}
        name={name}
        type="text"
        inputMode={inputMode}
        className="m3-input"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        aria-invalid={Boolean(error) || undefined}
        aria-describedby={error ? errorId : hint ? hintId : undefined}
      />
      {error ? (
        <span id={errorId} className="field-error" role="alert">
          {error}
        </span>
      ) : hint ? (
        <span id={hintId} className="muted-text">
          {hint}
        </span>
      ) : null}
    </div>
  );
}

function settingsToFormState(settings: UserSettings): SettingsFormState {
  return {
    dailyKcalTarget: String(settings.dailyKcalTarget),
    dailyProteinTargetG: String(settings.dailyProteinTargetG),
    dailyCarbsTargetG: String(settings.dailyCarbsTargetG),
    dailyFatTargetG: String(settings.dailyFatTargetG),
    dailyWaterTargetMl: String(settings.dailyWaterTargetMl),
    timezone: settings.timezone,
    defaultEstimationMode: settings.defaultEstimationMode,
    enablePublicDatasets: settings.enablePublicDatasets,
  };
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
  for (const [key, message] of Object.entries(error.fieldErrors)) {
    if (SETTINGS_FIELD_SET.has(key) && message) {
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
  const [byokStatus, setByokStatus] = useState<DemoByokKeyStatus>(() =>
    repository.mode === "demo"
      ? getDemoByokKeyStatus()
      : { configured: false, persistence: "none" },
  );
  const [byokInput, setByokInput] = useState("");
  const [showByokKey, setShowByokKey] = useState(false);
  const [byokError, setByokError] = useState<string | null>(null);
  const [byokNotice, setByokNotice] = useState<string | null>(null);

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

  const persistedTimeZone = persistedSettings?.timezone;
  const selectedTimeZone = form?.timezone;
  const trimmedTimeZoneFilter = timeZoneFilter.trim().toLowerCase();

  const { timeZoneGroups, filteredMatchCount } = useMemo(() => {
    const filtered = trimmedTimeZoneFilter
      ? allTimeZones.filter((zone) => {
          const lower = zone.toLowerCase();
          return (
            lower.includes(trimmedTimeZoneFilter) ||
            lower.replaceAll("_", " ").includes(trimmedTimeZoneFilter)
          );
        })
      : allTimeZones;

    const extraZones: string[] = [];
    if (!trimmedTimeZoneFilter && persistedTimeZone) {
      extraZones.push(persistedTimeZone);
    }
    if (selectedTimeZone) {
      extraZones.push(selectedTimeZone);
    }

    return {
      timeZoneGroups: groupTimeZonesByRegion(filtered, extraZones),
      filteredMatchCount: filtered.length,
    };
  }, [allTimeZones, trimmedTimeZoneFilter, persistedTimeZone, selectedTimeZone]);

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
      enablePublicDatasets: form.enablePublicDatasets,
    };

    const schemaResult = UpdateSettingsRequestSchema.safeParse(candidatePayload);
    let payloadToSend = candidatePayload;

    if (!schemaResult.success) {
      const formatted = extractSettingsFieldErrors(schemaResult.error);
      const errorKeys = Object.keys(formatted.fieldErrors ?? {});
      const allowServerTimeZoneCheck =
        errorKeys.length === 1 &&
        errorKeys[0] === "timezone" &&
        form.timezone.length > 0 &&
        (form.timezone === persistedSettings?.timezone || isMappedCanonicalTimeZone(form.timezone));

      if (!allowServerTimeZoneCheck) {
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
      const saved = await repository.updateSettings(normalizeSettingsPayload(payloadToSend));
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

  function handleSaveByokKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setByokError(null);
    setByokNotice(null);

    const result = setDemoByokKey(byokInput);
    if (!result.ok) {
      setByokError(result.error);
      return;
    }

    setByokStatus(getDemoByokKeyStatus());
    setByokInput("");
    setShowByokKey(false);
    setByokNotice(
      result.persistence === "memory"
        ? "Demo Gemini API key saved in memory only for this page view because sessionStorage is unavailable."
        : "Demo Gemini API key saved in sessionStorage for this tab session.",
    );
  }

  function handleRemoveByokKey() {
    clearDemoByokKey();
    setByokStatus(getDemoByokKeyStatus());
    setByokInput("");
    setShowByokKey(false);
    setByokError(null);
    setByokNotice("Demo Gemini API key removed from this session.");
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
          <NumericTargetField
            id="settings-kcal"
            name="dailyKcalTarget"
            label="Daily calories (kcal)"
            inputMode="numeric"
            value={form.dailyKcalTarget}
            disabled={saving}
            error={fieldErrors.dailyKcalTarget}
            onChange={(value) => updateField("dailyKcalTarget", value)}
          />

          <div className="form-grid-macros">
            <NumericTargetField
              id="settings-protein"
              name="dailyProteinTargetG"
              label="Protein target (g)"
              inputMode="decimal"
              value={form.dailyProteinTargetG}
              disabled={saving}
              error={fieldErrors.dailyProteinTargetG}
              onChange={(value) => updateField("dailyProteinTargetG", value)}
            />
            <NumericTargetField
              id="settings-carbs"
              name="dailyCarbsTargetG"
              label="Carbs target (g)"
              inputMode="decimal"
              value={form.dailyCarbsTargetG}
              disabled={saving}
              error={fieldErrors.dailyCarbsTargetG}
              onChange={(value) => updateField("dailyCarbsTargetG", value)}
            />
            <NumericTargetField
              id="settings-fat"
              name="dailyFatTargetG"
              label="Fat target (g)"
              inputMode="decimal"
              value={form.dailyFatTargetG}
              disabled={saving}
              error={fieldErrors.dailyFatTargetG}
              onChange={(value) => updateField("dailyFatTargetG", value)}
            />
          </div>

          <NumericTargetField
            id="settings-water"
            name="dailyWaterTargetMl"
            label="Hydration target (ml)"
            inputMode="numeric"
            value={form.dailyWaterTargetMl}
            disabled={saving}
            error={fieldErrors.dailyWaterTargetMl}
            hint="Set to 0 ml to disable the daily hydration target."
            onChange={(value) => updateField("dailyWaterTargetMl", value)}
          />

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
            {trimmedTimeZoneFilter && filteredMatchCount === 0 ? (
              <p className="muted-text">No matching time zones. Showing current selection.</p>
            ) : null}
            {fieldErrors.timezone ? (
              <span id="settings-timezone-error" className="field-error" role="alert">
                {fieldErrors.timezone}
              </span>
            ) : null}
            {timeZoneNotice ? <output className="muted-text">{timeZoneNotice}</output> : null}
          </div>

          <fieldset
            className="m3-fieldset"
            disabled={saving}
            aria-invalid={Boolean(fieldErrors.defaultEstimationMode) || undefined}
            aria-describedby={fieldErrors.defaultEstimationMode ? "settings-mode-error" : undefined}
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
              <span id="settings-mode-error" className="field-error" role="alert">
                {fieldErrors.defaultEstimationMode}
              </span>
            ) : null}
          </fieldset>

          <hr className="m3-divider" />

          <fieldset className="m3-fieldset" disabled={saving}>
            <legend className="field-label">Public Nutrition Datasets</legend>
            <div className="m3-switch-row">
              <input
                id="settings-public-datasets"
                name="enablePublicDatasets"
                type="checkbox"
                role="switch"
                checked={form.enablePublicDatasets}
                aria-checked={form.enablePublicDatasets}
                aria-describedby="settings-public-datasets-desc"
                onChange={(event) => updateField("enablePublicDatasets", event.target.checked)}
              />
              <div className="stack-xs">
                <label htmlFor="settings-public-datasets">
                  <strong>Enable public nutrition database lookups</strong>
                </label>
                <span id="settings-public-datasets-desc" className="muted-text">
                  {repository.mode === "demo"
                    ? "Off by default. When enabled in Demo Sandbox, searches run strictly against a curated in-memory sample dataset with zero external requests."
                    : "Off by default. When enabled, searches you trigger in Saved Foods or Preview & Confirm send the food query to Open Food Facts (and USDA FoodData Central when configured on this server). Existing logged meals and Saved Foods are never changed automatically."}
                </span>
              </div>
            </div>
            {fieldErrors.enablePublicDatasets ? (
              <span className="field-error" role="alert">
                {fieldErrors.enablePublicDatasets}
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

      {repository.mode === "demo" ? (
        <section className="m3-card stack-md" aria-labelledby="demo-byok-heading">
          <div className="stack-sm">
            <div className="byok-header-row">
              <h2 id="demo-byok-heading" className="section-title">
                Demo Gemini API Key (BYOK)
              </h2>
              <span
                className={
                  byokStatus.persistence === "memory" ? "m3-chip m3-chip-warning" : "m3-chip"
                }
              >
                {byokStatus.persistence === "session"
                  ? "Configured for this tab session"
                  : byokStatus.persistence === "memory"
                    ? "Configured in memory only"
                    : "Not set"}
              </span>
            </div>
            <p className="muted-text">
              Optional. Stored strictly in this browser tab&apos;s sessionStorage (or RAM if storage
              is blocked). Requests go directly from your browser to the Google Gemini API (store:
              false) — never sent to the Kcal Ledger Worker and never saved to localStorage. Cleared
              on Remove key, Exit Demo, or closing this tab.
            </p>
            <p className="muted-text">
              Model: <code>{DEFAULT_GEMINI_MODEL}</code> (read-only)
            </p>
          </div>

          <form className="stack-sm" noValidate onSubmit={handleSaveByokKey}>
            <label htmlFor="demo-byok-gemini-key" className="field-label">
              Gemini API key
            </label>
            <div className="m3-field-group">
              <input
                id="demo-byok-gemini-key"
                name="demoGeminiApiKey"
                type={showByokKey ? "text" : "password"}
                className="m3-input"
                value={byokInput}
                onChange={(event) => {
                  setByokInput(event.target.value);
                  setByokError(null);
                  setByokNotice(null);
                }}
                placeholder="Paste your Gemini API key"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                aria-invalid={Boolean(byokError) || undefined}
                aria-describedby={
                  byokError ? "demo-byok-key-hint demo-byok-key-error" : "demo-byok-key-hint"
                }
              />
              <button
                type="button"
                className="m3-btn-outlined"
                aria-pressed={showByokKey}
                aria-label={showByokKey ? "Hide API key" : "Show API key"}
                onClick={() => setShowByokKey((prev) => !prev)}
              >
                {showByokKey ? "Hide" : "Show"}
              </button>
            </div>
            <p id="demo-byok-key-hint" className="muted-text">
              The input clears after saving and is never re-populated from storage. To rotate your
              key, paste a new one and save.
            </p>
            {byokError ? (
              <span id="demo-byok-key-error" className="field-error" role="alert">
                {byokError}
              </span>
            ) : null}
            {byokNotice ? (
              <output
                className={
                  byokStatus.persistence === "memory" ? "m3-banner-warning" : "m3-banner-success"
                }
              >
                {byokNotice}
              </output>
            ) : null}
            <div className="diary-meal-actions">
              <button type="submit" className="m3-btn-filled">
                Save key
              </button>
              <button
                type="button"
                className="m3-btn-outlined"
                disabled={!byokStatus.configured}
                onClick={handleRemoveByokKey}
              >
                Remove key
              </button>
            </div>
          </form>
        </section>
      ) : null}

      <section className="m3-card stack-sm" aria-labelledby="settings-session-heading">
        {repository.mode === "demo" ? (
          <>
            <h2 id="settings-session-heading" className="section-title">
              Demo Sandbox
            </h2>
            <p className="muted-text">
              Leaves the in-memory Demo Sandbox and returns to the unlock screen. No Owner session
              cookies are touched.
            </p>
            <div>
              <button
                type="button"
                className="m3-btn-outlined"
                onClick={() => {
                  void onLogout();
                }}
              >
                Exit Demo
              </button>
            </div>
          </>
        ) : (
          <>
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
          </>
        )}
      </section>
    </div>
  );
}
