import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { DEFAULT_GEMINI_MODEL } from "../../shared/estimation.ts";
import { DEMO_BYOK_STORAGE_KEY, clearDemoByokKey } from "../data/demoByokKey.ts";

const { simulatedUnsupportedZones } = vi.hoisted(() => ({
  simulatedUnsupportedZones: new Set<string>(),
}));

vi.mock("../../shared/timezone.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/timezone.ts")>();
  return {
    ...actual,
    isValidIanaTimeZone: (value: string) =>
      !simulatedUnsupportedZones.has(value) && actual.isValidIanaTimeZone(value),
  };
});

import {
  DEFAULT_USER_SETTINGS,
  type UpdateSettingsRequest,
  type UserSettings,
} from "../../shared/settings.ts";
import { ApiError } from "../data/apiError.ts";
import type { DataRepository } from "../data/repository.ts";
import { SettingsView } from "./SettingsView.tsx";

function mockBrowserTimeZone(timeZone: string): void {
  const originalDateTimeFormat = Intl.DateTimeFormat;
  vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function DateTimeFormatStub(
    ...args: ConstructorParameters<typeof Intl.DateTimeFormat>
  ) {
    const instance = new originalDateTimeFormat(...args);
    if (args.length === 0) {
      const resolved = instance.resolvedOptions();
      const stub = Object.create(instance) as Intl.DateTimeFormat;
      stub.resolvedOptions = () => ({
        ...resolved,
        timeZone,
      });
      return stub;
    }
    return instance;
  } as typeof Intl.DateTimeFormat);
}

function createStubRepository(overrides: Partial<DataRepository> = {}): DataRepository {
  return {
    mode: "owner",
    getSettings: vi.fn<() => Promise<UserSettings>>().mockResolvedValue({
      ...DEFAULT_USER_SETTINGS,
    }),
    updateSettings: vi
      .fn<(input: UpdateSettingsRequest) => Promise<UserSettings>>()
      .mockImplementation(async (input) => ({
        ...input,
        updatedAt: "2026-12-20T15:30:00.000Z",
      })),
    getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(),
    createMeal: vi.fn<DataRepository["createMeal"]>(),
    updateMeal: vi.fn<DataRepository["updateMeal"]>(),
    deleteMeal: vi.fn<DataRepository["deleteMeal"]>(),
    createHydration: vi.fn<DataRepository["createHydration"]>(),
    updateHydration: vi.fn<DataRepository["updateHydration"]>(),
    deleteHydration: vi.fn<DataRepository["deleteHydration"]>(),
    getSavedFoods: vi.fn<DataRepository["getSavedFoods"]>(),
    createSavedFood: vi.fn<DataRepository["createSavedFood"]>(),
    updateSavedFood: vi.fn<DataRepository["updateSavedFood"]>(),
    deleteSavedFood: vi.fn<DataRepository["deleteSavedFood"]>(),
    estimateMeal: vi.fn<DataRepository["estimateMeal"]>(),
    searchPublicFoods: vi.fn<DataRepository["searchPublicFoods"]>(),
    ...overrides,
  };
}

function noopLogout(): Promise<void> {
  return Promise.resolve();
}

describe("SettingsView seam", () => {
  afterEach(() => {
    simulatedUnsupportedZones.clear();
    clearDemoByokKey();
    sessionStorage.clear();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("shows loading state then displays unsaved defaults notice when updatedAt is null", async () => {
    let resolveFetch!: (value: UserSettings) => void;
    const repository = createStubRepository({
      getSettings: vi.fn<() => Promise<UserSettings>>(
        () =>
          new Promise((resolve) => {
            resolveFetch = resolve;
          }),
      ),
    });

    render(<SettingsView repository={repository} loggingOut={false} onLogout={noopLogout} />);

    expect(screen.getByText(/Loading Daily Targets/i)).toBeInTheDocument();

    resolveFetch({ ...DEFAULT_USER_SETTINGS });

    expect(await screen.findByText(/Using default targets \(not yet saved\)/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Daily calories/i)).toHaveValue("2000");
    expect(screen.getByLabelText(/Protein target/i)).toHaveValue("150");
    expect(screen.getByLabelText(/Carbs target/i)).toHaveValue("220");
    expect(screen.getByLabelText(/Fat target/i)).toHaveValue("70");
    expect(screen.getByLabelText(/Hydration target/i)).toHaveValue("2000");
    expect(screen.getByLabelText("Time zone")).toHaveValue("UTC");
    expect(screen.getByRole("radio", { name: /Hybrid/i })).toBeChecked();
  });

  it("shows recoverable load error with Retry and ignores stale responses after unmount", async () => {
    const user = userEvent.setup();
    const getSettings = vi
      .fn<() => Promise<UserSettings>>()
      .mockRejectedValueOnce(new TypeError("Network down"))
      .mockResolvedValueOnce({
        ...DEFAULT_USER_SETTINGS,
        dailyKcalTarget: 2300,
        timezone: "Europe/Rome",
        updatedAt: "2026-12-20T12:00:00.000Z",
      });
    const repository = createStubRepository({ getSettings });

    render(<SettingsView repository={repository} loggingOut={false} onLogout={noopLogout} />);

    expect(await screen.findByRole("alert")).toHaveTextContent(/Unable to load Daily Targets/i);
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByLabelText(/Daily calories/i)).toHaveValue("2300");
    expect(screen.getByText(/Last saved:/i)).toBeInTheDocument();
    expect(getSettings).toHaveBeenCalledTimes(2);

    // Unmount while a fetch is still pending — should not call onUnauthorized or throw.
    let rejectPending!: (error: unknown) => void;
    const onUnauthorized = vi.fn<() => void>();
    const pendingRepo = createStubRepository({
      getSettings: vi.fn<() => Promise<UserSettings>>(
        () =>
          new Promise((_, reject) => {
            rejectPending = reject;
          }),
      ),
    });
    const { unmount } = render(
      <SettingsView
        repository={pendingRepo}
        loggingOut={false}
        onLogout={noopLogout}
        onUnauthorized={onUnauthorized}
      />,
    );
    unmount();
    rejectPending(new ApiError("Unauthorized", 401));
    await Promise.resolve();
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("enforces strict client validation without coercing empty strings to 0 and guides decimal dots", async () => {
    const user = userEvent.setup();
    const updateSettings = vi.fn<(input: UpdateSettingsRequest) => Promise<UserSettings>>();
    const repository = createStubRepository({ updateSettings });

    render(<SettingsView repository={repository} loggingOut={false} onLogout={noopLogout} />);

    const kcalInput = await screen.findByLabelText(/Daily calories/i);
    const proteinInput = screen.getByLabelText(/Protein target/i);
    const waterInput = screen.getByLabelText(/Hydration target/i);

    await user.clear(kcalInput);
    await user.clear(proteinInput);
    await user.type(proteinInput, "150,5");
    await user.clear(waterInput);
    await user.type(waterInput, "1500.5");

    await user.click(screen.getByRole("button", { name: "Save targets" }));

    expect(updateSettings).not.toHaveBeenCalled();
    expect(kcalInput).toHaveAttribute("aria-invalid", "true");
    expect(proteinInput).toHaveAttribute("aria-invalid", "true");
    expect(waterInput).toHaveAttribute("aria-invalid", "true");

    const proteinErrorId = proteinInput.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(proteinErrorId)).toHaveTextContent(/dot for decimals/i);
    const kcalErrorId = kcalInput.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(kcalErrorId)).toHaveTextContent(/Daily calories is required/i);
    const waterErrorId = waterInput.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(waterErrorId)).toHaveTextContent(/whole number/i);
  });

  it("maps server 400 fieldErrors, preserves typed inputs on failure, confirms save, and clears notice on edit", async () => {
    const user = userEvent.setup();
    const updateSettings = vi
      .fn<(input: UpdateSettingsRequest) => Promise<UserSettings>>()
      .mockRejectedValueOnce(
        new ApiError("Enter a valid canonical IANA time zone.", 400, undefined, {
          timezone: "Enter a valid canonical IANA time zone.",
        }),
      )
      .mockRejectedValueOnce(new TypeError("Offline"))
      .mockImplementationOnce(async (input) => ({
        ...input,
        updatedAt: "2026-12-20T16:00:00.000Z",
      }));

    const repository = createStubRepository({ updateSettings });
    render(<SettingsView repository={repository} loggingOut={false} onLogout={noopLogout} />);

    const kcalInput = await screen.findByLabelText(/Daily calories/i);
    await user.clear(kcalInput);
    await user.type(kcalInput, "2400");
    await user.click(screen.getByRole("radio", { name: /^Manual\b/i }));

    // 1st submit: server 400 fieldError
    await user.click(screen.getByRole("button", { name: "Save targets" }));
    const tzSelect = screen.getByLabelText("Time zone");
    expect(tzSelect).toHaveAttribute("aria-invalid", "true");
    expect(kcalInput).toHaveValue("2400");

    // 2nd submit: network failure preserves inputs
    await user.click(screen.getByRole("button", { name: "Save targets" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Unable to save Daily Targets/i);
    expect(kcalInput).toHaveValue("2400");

    // 3rd submit: succeeds
    await user.click(screen.getByRole("button", { name: "Save targets" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/Daily targets saved/i);
    expect(screen.getByText(/Last saved:/i)).toBeInTheDocument();

    // Editing any field clears confirmation notice
    await user.clear(kcalInput);
    await user.type(kcalInput, "2500");
    expect(screen.queryByText(/Daily targets saved/i)).not.toBeInTheDocument();
  });

  it("filters grouped time zone options, keeps unsupported persisted zones selectable, and normalizes browser aliases", async () => {
    const user = userEvent.setup();
    const repository = createStubRepository({
      getSettings: vi.fn<() => Promise<UserSettings>>().mockResolvedValue({
        ...DEFAULT_USER_SETTINGS,
        timezone: "Custom/PersistedZone",
        updatedAt: "2026-12-20T12:00:00.000Z",
      }),
    });

    mockBrowserTimeZone("Europe/Kyiv");

    render(<SettingsView repository={repository} loggingOut={false} onLogout={noopLogout} />);

    const tzSelect = (await screen.findByLabelText("Time zone")) as HTMLSelectElement;
    expect(tzSelect).toHaveValue("Custom/PersistedZone");
    expect(
      within(tzSelect).getByRole("option", { name: "Custom/PersistedZone" }),
    ).toBeInTheDocument();
    expect(tzSelect.querySelectorAll("optgroup").length).toBeGreaterThan(1);

    const filterInput = screen.getByLabelText(/Filter time zones/i);
    await user.type(filterInput, "Rome");
    expect(within(tzSelect).getByRole("option", { name: "Europe/Rome" })).toBeInTheDocument();
    expect(
      within(tzSelect).getByRole("option", { name: "Custom/PersistedZone" }),
    ).toBeInTheDocument();
    expect(
      within(tzSelect).queryByRole("option", { name: "America/New_York" }),
    ).not.toBeInTheDocument();

    await user.clear(filterInput);
    await user.type(filterInput, "New York");
    expect(within(tzSelect).getByRole("option", { name: "America/New_York" })).toBeInTheDocument();

    await user.clear(filterInput);
    await user.type(filterInput, "zzzzz");
    expect(
      screen.getByText(/No matching time zones\. Showing current selection\./i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Use browser time zone" }));
    expect(tzSelect).toHaveValue("Europe/Kiev");
    expect(screen.getByRole("status")).toHaveTextContent(/Europe\/Kyiv.*Europe\/Kiev/i);

    await user.type(filterInput, "Rome");
    expect(
      within(tzSelect).queryByRole("option", { name: "Custom/PersistedZone" }),
    ).not.toBeInTheDocument();
    expect(within(tzSelect).getByRole("option", { name: "Europe/Kiev" })).toBeInTheDocument();
  });

  it("submits mapped canonical aliases even when omitted from a non-V8 browser ICU set", async () => {
    const user = userEvent.setup();
    simulatedUnsupportedZones.add("Europe/Kiev");
    mockBrowserTimeZone("Europe/Kyiv");

    const updateSettings = vi
      .fn<(input: UpdateSettingsRequest) => Promise<UserSettings>>()
      .mockImplementation(async (input) => ({
        ...input,
        updatedAt: "2026-12-20T17:00:00.000Z",
      }));
    const repository = createStubRepository({ updateSettings });

    render(<SettingsView repository={repository} loggingOut={false} onLogout={noopLogout} />);

    const tzSelect = (await screen.findByLabelText("Time zone")) as HTMLSelectElement;
    await user.click(screen.getByRole("button", { name: "Use browser time zone" }));
    expect(tzSelect).toHaveValue("Europe/Kiev");

    await user.click(screen.getByRole("button", { name: "Save targets" }));
    expect(updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        timezone: "Europe/Kiev",
      }),
    );
    expect(await screen.findByRole("status")).toHaveTextContent(/Daily targets saved/i);
  });

  it("leaves selected time zone unchanged and announces notice for unsupported browser time zones", async () => {
    const user = userEvent.setup();
    mockBrowserTimeZone("Mars/Olympus");
    const repository = createStubRepository({
      getSettings: vi.fn<() => Promise<UserSettings>>().mockResolvedValue({
        ...DEFAULT_USER_SETTINGS,
        timezone: "Europe/Rome",
        updatedAt: "2026-12-20T12:00:00.000Z",
      }),
    });

    render(<SettingsView repository={repository} loggingOut={false} onLogout={noopLogout} />);

    const tzSelect = (await screen.findByLabelText("Time zone")) as HTMLSelectElement;
    expect(tzSelect).toHaveValue("Europe/Rome");

    await user.click(screen.getByRole("button", { name: "Use browser time zone" }));
    expect(tzSelect).toHaveValue("Europe/Rome");
    expect(screen.getByRole("status")).toHaveTextContent(
      /Mars\/Olympus.*not in the supported canonical list/i,
    );
  });

  it("invokes onUnauthorized on 401 and wires shared logout state to 'Log out of Owner session'", async () => {
    const user = userEvent.setup();
    const onUnauthorized = vi.fn<() => void>();
    const onLogout = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

    const unauthRepo = createStubRepository({
      getSettings: vi
        .fn<() => Promise<UserSettings>>()
        .mockRejectedValue(new ApiError("Unauthorized", 401)),
    });

    const { unmount } = render(
      <SettingsView
        repository={unauthRepo}
        loggingOut={false}
        onLogout={onLogout}
        onUnauthorized={onUnauthorized}
      />,
    );

    await waitFor(() => {
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
    });
    unmount();

    const okRepo = createStubRepository();
    const { rerender } = render(
      <SettingsView
        repository={okRepo}
        loggingOut={false}
        onLogout={onLogout}
        onUnauthorized={onUnauthorized}
      />,
    );

    const logoutButton = await screen.findByRole("button", { name: "Log out of Owner session" });
    expect(logoutButton).toBeEnabled();
    await user.click(logoutButton);
    expect(onLogout).toHaveBeenCalledTimes(1);

    rerender(
      <SettingsView
        repository={okRepo}
        loggingOut={true}
        onLogout={onLogout}
        onUnauthorized={onUnauthorized}
      />,
    );
    expect(screen.getByRole("button", { name: "Logging out..." })).toBeDisabled();
  });

  it("renders Demo Sandbox exit card without Owner session copy when repository.mode is demo", async () => {
    const user = userEvent.setup();
    const onExit = vi.fn<() => void>();
    const demoRepo = createStubRepository({ mode: "demo" });

    render(<SettingsView repository={demoRepo} loggingOut={false} onLogout={onExit} />);

    expect(await screen.findByRole("heading", { name: "Demo Sandbox" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Owner Session" })).not.toBeInTheDocument();
    expect(screen.getByText(/No Owner session cookies are touched/i)).toBeInTheDocument();

    const exitButton = screen.getByRole("button", { name: "Exit Demo" });
    await user.click(exitButton);
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it("never renders the Demo BYOK Gemini card in Owner mode", async () => {
    const ownerRepo = createStubRepository({ mode: "owner" });
    render(
      <SettingsView repository={ownerRepo} loggingOut={false} onLogout={vi.fn<() => void>()} />,
    );

    expect(await screen.findByRole("heading", { name: "Owner Session" })).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Demo Gemini API Key (BYOK)" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Gemini API key")).not.toBeInTheDocument();
  });

  it("manages Demo BYOK Gemini key strictly in sessionStorage with isolated form, validation, Show/Hide reset, input clear, and RAM fallback notice", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const localSetSpy = vi.spyOn(localStorage, "setItem");
    const updateSettingsSpy = vi.fn<DataRepository["updateSettings"]>();
    const demoRepo = createStubRepository({
      mode: "demo",
      updateSettings: updateSettingsSpy,
    });

    render(
      <SettingsView repository={demoRepo} loggingOut={false} onLogout={vi.fn<() => void>()} />,
    );

    expect(
      await screen.findByRole("heading", { name: "Demo Gemini API Key (BYOK)" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Not set")).toBeInTheDocument();
    expect(screen.getByText(DEFAULT_GEMINI_MODEL)).toBeInTheDocument();
    expect(screen.getByText(/sessionStorage/i)).toBeInTheDocument();
    expect(screen.getByText(/never sent to the Kcal Ledger Worker/i)).toBeInTheDocument();

    const keyInput = screen.getByLabelText("Gemini API key");
    expect(keyInput).toHaveAttribute("type", "password");
    expect(keyInput).toHaveAttribute("autocomplete", "off");
    expect(keyInput).toHaveAttribute("spellcheck", "false");

    const removeButton = screen.getByRole("button", { name: "Remove key" });
    expect(removeButton).toBeDisabled();

    // Validation rejects whitespace-only key without calling updateSettings or fetch
    await user.type(keyInput, "   ");
    await user.click(screen.getByRole("button", { name: "Save key" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a Gemini API key.");
    expect(keyInput).toHaveAttribute("aria-describedby", "demo-byok-key-hint demo-byok-key-error");
    expect(updateSettingsSpy).not.toHaveBeenCalled();

    // Show/Hide toggle works with aria-pressed and resets to hidden on Save
    await user.clear(keyInput);
    await user.type(keyInput, "AIzaSySettingsKey123");
    const toggleButton = screen.getByRole("button", { name: "Show API key" });
    expect(toggleButton).toHaveAttribute("aria-pressed", "false");
    await user.click(toggleButton);
    expect(keyInput).toHaveAttribute("type", "text");
    expect(screen.getByRole("button", { name: "Hide API key" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "Save key" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      /saved in sessionStorage for this tab session/i,
    );
    expect(screen.getByText("Configured for this tab session")).toBeInTheDocument();
    expect(keyInput).toHaveValue("");
    expect(keyInput).toHaveAttribute("type", "password");
    expect(screen.getByRole("button", { name: "Show API key" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(sessionStorage.getItem(DEMO_BYOK_STORAGE_KEY)).toBe("AIzaSySettingsKey123");
    expect(removeButton).toBeEnabled();

    // RAM fallback warning when sessionStorage.setItem throws SecurityError
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
      throw new DOMException("Blocked", "SecurityError");
    });
    await user.type(keyInput, "AIzaSyRamFallbackKey");
    await user.click(screen.getByRole("button", { name: "Save key" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/saved in memory only/i);
    expect(screen.getByText("Configured in memory only")).toBeInTheDocument();

    // Remove key purges sessionStorage & RAM and resets status
    await user.click(removeButton);
    expect(await screen.findByRole("status")).toHaveTextContent(/removed from this session/i);
    expect(screen.getByText("Not set")).toBeInTheDocument();
    expect(sessionStorage.getItem(DEMO_BYOK_STORAGE_KEY)).toBeNull();
    expect(removeButton).toBeDisabled();

    expect(localSetSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(updateSettingsSpy).not.toHaveBeenCalled();
  });

  it("renders accessible Public Nutrition Datasets switch defaulting off with distinct Owner vs Demo copy and saves via Save targets", async () => {
    const user = userEvent.setup();
    const updateSettings = vi
      .fn<DataRepository["updateSettings"]>()
      .mockImplementation(async (input) => ({
        ...input,
        updatedAt: "2026-12-29T10:00:00.000Z",
      }));

    const ownerRepo = createStubRepository({ mode: "owner", updateSettings });
    const { unmount } = render(
      <SettingsView repository={ownerRepo} loggingOut={false} onLogout={vi.fn<() => void>()} />,
    );
    const ownerSwitch = await screen.findByRole("switch", {
      name: /Enable public nutrition database lookups/i,
    });
    expect(ownerSwitch).not.toBeChecked();
    expect(screen.getByText(/send the food query to Open Food Facts/i)).toBeInTheDocument();

    await user.click(ownerSwitch);
    expect(ownerSwitch).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Save targets" }));
    await waitFor(() =>
      expect(updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({ enablePublicDatasets: true }),
      ),
    );
    unmount();

    const demoRepo = createStubRepository({ mode: "demo" });
    render(
      <SettingsView repository={demoRepo} loggingOut={false} onLogout={vi.fn<() => void>()} />,
    );
    const demoSwitch = await screen.findByRole("switch", {
      name: /Enable public nutrition database lookups/i,
    });
    expect(demoSwitch).not.toBeChecked();
    expect(screen.getByText(/curated in-memory sample dataset/i)).toBeInTheDocument();
  });
});
