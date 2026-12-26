import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import App from "./App.tsx";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeEmptyDiaryResponse(date = "2026-12-20") {
  return {
    date,
    meals: [],
    hydration: [],
    settings: {
      dailyKcalTarget: 2000,
      dailyProteinTargetG: 150,
      dailyCarbsTargetG: 220,
      dailyFatTargetG: 70,
      dailyWaterTargetMl: 2000,
      timezone: "UTC",
      defaultEstimationMode: "hybrid" as const,
      updatedAt: null,
    },
    summary: {
      entryDate: date,
      totalKcal: 0,
      totalProteinG: 0,
      totalCarbsG: 0,
      totalFatG: 0,
      totalWaterMl: 0,
      kcalTarget: 2000,
      proteinTargetG: 150,
      carbsTargetG: 220,
      fatTargetG: 70,
      waterTargetMl: 2000,
    },
  };
}

describe("App authentication and shell seam", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.documentElement.classList.remove("dark");
    document.documentElement.classList.add("light");
    localStorage.clear();
  });

  it("renders LoginView when unauthenticated and surfaces unconfigured-secrets state", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse({ authenticated: false, mode: null, configured: false }));

    render(<App />);

    expect(await screen.findByRole("heading", { name: "Kcal Ledger" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("OWNER_PASSPHRASE_HASH");
    expect(screen.getByRole("button", { name: "Unlock ledger" })).toBeDisabled();
    expect(fetchSpy).toHaveBeenCalledWith("/api/auth/me", expect.any(Object));
  });

  it("shows connection error with Retry when /api/auth/me fails instead of claiming unconfigured secrets", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new TypeError("NetworkError"))
      .mockResolvedValueOnce(jsonResponse({ authenticated: false, mode: null, configured: true }));

    render(<App />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Unable to reach the server/i);
    expect(alert).not.toHaveTextContent("OWNER_PASSPHRASE_HASH");
    expect(screen.getByRole("button", { name: "Unlock ledger" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Unlock ledger" })).toBeEnabled();
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("unlocks into the authenticated Owner shell, switches tabs and theme, and logs out with JSON payload", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/auth/me")) {
        return jsonResponse({ authenticated: false, mode: null, configured: true });
      }
      if (url.endsWith("/api/auth/login")) {
        return jsonResponse({ authenticated: true, mode: "owner" });
      }
      if (url.endsWith("/api/auth/logout")) {
        return jsonResponse({ ok: true });
      }
      if (url.includes("/api/diary")) {
        return jsonResponse(makeEmptyDiaryResponse());
      }
      if (url.includes("/api/saved-foods")) {
        return jsonResponse({ items: [] });
      }
      if (url.endsWith("/api/settings")) {
        return jsonResponse({
          dailyKcalTarget: 2000,
          dailyProteinTargetG: 150,
          dailyCarbsTargetG: 220,
          dailyFatTargetG: 70,
          dailyWaterTargetMl: 2000,
          timezone: "UTC",
          defaultEstimationMode: "hybrid",
          updatedAt: null,
        });
      }
      return jsonResponse({ error: "Not found" }, 404);
    });

    render(<App />);

    const input = await screen.findByLabelText("Owner passphrase");
    await user.type(input, "correct-horse-battery-staple-99");
    await user.click(screen.getByRole("button", { name: "Unlock ledger" }));

    expect(await screen.findByText("Owner")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Diary" })).toHaveAttribute("aria-current", "page");

    await user.click(screen.getByRole("button", { name: "Saved Foods" }));
    expect(screen.getByRole("button", { name: "Saved Foods" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(await screen.findByRole("heading", { name: "Saved Foods" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Settings" }));
    expect(await screen.findByRole("heading", { name: "Daily Targets" })).toBeInTheDocument();

    const themeButton = screen.getByRole("button", { name: /Switch to dark theme/i });
    await user.click(themeButton);
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    await user.click(screen.getByRole("button", { name: "Log out" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Unlock ledger" })).toBeInTheDocument();
    });

    const logoutCall = fetchSpy.mock.calls.find(([req]) => {
      const url = typeof req === "string" ? req : req instanceof URL ? req.href : req.url;
      return url.includes("/api/auth/logout");
    });
    expect(logoutCall).toBeDefined();
    const logoutInit = logoutCall?.[1] as RequestInit;
    expect(logoutInit.method).toBe("POST");
    expect(logoutInit.headers).toEqual({ "Content-Type": "application/json" });
    expect(logoutInit.body).toBe("{}");
  });

  it("stays in the Owner shell with an alert if POST /api/auth/logout fails", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/auth/me")) {
        return jsonResponse({ authenticated: true, mode: "owner", configured: true });
      }
      if (url.includes("/api/diary")) {
        return jsonResponse(makeEmptyDiaryResponse());
      }
      if (url.endsWith("/api/auth/logout")) {
        return jsonResponse({ error: "Server unavailable" }, 503);
      }
      return jsonResponse({ error: "Not found" }, 404);
    });

    render(<App />);
    expect(await screen.findByText("Owner")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Log out" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/Unable to clear server session/i);
    expect(screen.getByText("Owner")).toBeInTheDocument();
  });

  it("persists updated Daily Targets across reload and logs out from Settings with shared disabled state", async () => {
    const user = userEvent.setup();
    let storedSettings = {
      dailyKcalTarget: 2000,
      dailyProteinTargetG: 150,
      dailyCarbsTargetG: 220,
      dailyFatTargetG: 70,
      dailyWaterTargetMl: 2000,
      timezone: "UTC",
      defaultEstimationMode: "hybrid" as "hybrid" | "ai_only" | "manual",
      updatedAt: null as string | null,
    };

    let resolveLogout!: (res: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/auth/me")) {
        return jsonResponse({ authenticated: true, mode: "owner", configured: true });
      }
      if (url.includes("/api/diary")) {
        return jsonResponse(makeEmptyDiaryResponse());
      }
      if (url.endsWith("/api/settings") && (!init?.method || init.method === "GET")) {
        return jsonResponse(storedSettings);
      }
      if (url.endsWith("/api/settings") && init?.method === "PUT") {
        const rawBody = typeof init.body === "string" ? init.body : "";
        const body = JSON.parse(rawBody) as typeof storedSettings;
        storedSettings = { ...body, updatedAt: "2026-12-20T16:10:00.000Z" };
        return jsonResponse(storedSettings);
      }
      if (url.endsWith("/api/auth/logout")) {
        return new Promise<Response>((resolve) => {
          resolveLogout = resolve;
        });
      }
      return jsonResponse({ error: "Not found" }, 404);
    });

    const firstRender = render(<App />);
    expect(await screen.findByText("Owner")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Settings" }));

    const kcalInput = await screen.findByLabelText(/Daily calories/i);
    await user.clear(kcalInput);
    await user.type(kcalInput, "2350");
    await user.selectOptions(screen.getByLabelText("Time zone"), "Europe/Rome");
    await user.click(screen.getByRole("radio", { name: /AI only/i }));
    await user.click(screen.getByRole("button", { name: "Save targets" }));

    expect(await screen.findByRole("status")).toHaveTextContent(/Daily targets saved/i);
    firstRender.unmount();

    // Simulate reload
    render(<App />);
    expect(await screen.findByText("Owner")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Settings" }));

    expect(await screen.findByLabelText(/Daily calories/i)).toHaveValue("2350");
    expect(screen.getByLabelText("Time zone")).toHaveValue("Europe/Rome");
    expect(screen.getByRole("radio", { name: /AI only/i })).toBeChecked();

    await user.click(screen.getByRole("button", { name: "Log out of Owner session" }));
    const disabledLogoutButtons = screen.getAllByRole("button", { name: "Logging out..." });
    expect(disabledLogoutButtons).toHaveLength(2);
    for (const btn of disabledLogoutButtons) {
      expect(btn).toBeDisabled();
    }

    resolveLogout(jsonResponse({ ok: true }));
    expect(await screen.findByRole("button", { name: "Unlock ledger" })).toBeInTheDocument();
  });

  it("transitions to LoginView with enabled form and sessionNotice on mid-session 401 and clears notice on re-login", async () => {
    const user = userEvent.setup();
    let settingsAuthorized = false;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/auth/me")) {
        return jsonResponse({ authenticated: true, mode: "owner", configured: true });
      }
      if (url.endsWith("/api/auth/login")) {
        settingsAuthorized = true;
        return jsonResponse({ authenticated: true, mode: "owner" });
      }
      if (url.includes("/api/diary")) {
        return jsonResponse(makeEmptyDiaryResponse());
      }
      if (url.includes("/api/saved-foods")) {
        return jsonResponse({ items: [] });
      }
      if (url.endsWith("/api/settings")) {
        if (!settingsAuthorized) {
          return jsonResponse({ error: "Unauthorized" }, 401);
        }
        return jsonResponse({
          dailyKcalTarget: 2000,
          dailyProteinTargetG: 150,
          dailyCarbsTargetG: 220,
          dailyFatTargetG: 70,
          dailyWaterTargetMl: 2000,
          timezone: "UTC",
          defaultEstimationMode: "hybrid",
          updatedAt: null,
        });
      }
      return jsonResponse({ error: "Not found" }, 404);
    });

    render(<App />);
    expect(await screen.findByText("Owner")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Settings" }));

    expect(await screen.findByRole("status")).toHaveTextContent(/Your Owner session expired/i);
    const passphraseInput = screen.getByLabelText("Owner passphrase");
    expect(passphraseInput).toBeEnabled();
    expect(screen.getByRole("button", { name: "Unlock ledger" })).toBeEnabled();

    await user.type(passphraseInput, "correct-horse-battery-staple-99");
    await user.click(screen.getByRole("button", { name: "Unlock ledger" }));

    expect(await screen.findByText("Owner")).toBeInTheDocument();
    expect(screen.queryByText(/Your Owner session expired/i)).not.toBeInTheDocument();
  });

  it("does not write themePreference to localStorage on initial mount and persists only on explicit toggle", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/auth/me")) {
        return jsonResponse({ authenticated: true, mode: "owner", configured: true });
      }
      if (url.includes("/api/diary")) {
        return jsonResponse(makeEmptyDiaryResponse());
      }
      return jsonResponse({ error: "Not found" }, 404);
    });

    render(<App />);
    expect(await screen.findByText("Owner")).toBeInTheDocument();
    expect(localStorage.getItem("themePreference")).toBeNull();

    await user.click(screen.getByRole("button", { name: /Switch to dark theme/i }));
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem("themePreference")).toBe("dark");

    await user.click(screen.getByRole("button", { name: /Switch to light theme/i }));
    expect(document.documentElement.classList.contains("light")).toBe(true);
    expect(localStorage.getItem("themePreference")).toBe("light");
  });

  it("loads DiaryView, logs a manual meal updating totals, and recovers from /api/diary 401", async () => {
    const user = userEvent.setup();
    let diaryAuthorized = true;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/auth/me")) {
        return jsonResponse({ authenticated: true, mode: "owner", configured: true });
      }
      if (url.includes("/api/diary")) {
        if (!diaryAuthorized) {
          return jsonResponse({ error: "Unauthorized" }, 401);
        }
        return jsonResponse(makeEmptyDiaryResponse("2026-12-20"));
      }
      if (url.endsWith("/api/meals") && init?.method === "POST") {
        const rawBody = typeof init.body === "string" ? init.body : "{}";
        const body = JSON.parse(rawBody) as {
          clientRequestId: string;
          entryDate: string;
          mealSlot: "breakfast" | "lunch" | "dinner" | "snack" | null;
          name: string;
          kcal: number;
          proteinG: number;
          carbsG: number;
          fatG: number;
        };
        return jsonResponse(
          {
            id: "meal-app-1",
            clientRequestId: body.clientRequestId,
            entryDate: body.entryDate,
            loggedAt: "2026-12-20T12:00:00.000Z",
            mealSlot: body.mealSlot,
            name: body.name,
            kcal: body.kcal,
            proteinG: body.proteinG,
            carbsG: body.carbsG,
            fatG: body.fatG,
            source: "user",
            assumption: null,
            rawInput: null,
            createdAt: "2026-12-20T12:00:00.000Z",
            updatedAt: "2026-12-20T12:00:00.000Z",
            savedFoodId: null,
            loggedAmount: null,
            loggedUnit: null,
          },
          201,
        );
      }
      return jsonResponse({ error: "Not found" }, 404);
    });

    render(<App />);
    expect(await screen.findByText("0 / 2000 kcal")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add meal" }));
    await user.type(screen.getByLabelText("Meal name"), "Pasta");
    await user.clear(screen.getByLabelText("Calories (kcal)"));
    await user.type(screen.getByLabelText("Calories (kcal)"), "520");
    await user.click(screen.getByRole("button", { name: "Save meal" }));

    expect(await screen.findByText("520 / 2000 kcal")).toBeInTheDocument();
    expect(screen.getByText("Pasta")).toBeInTheDocument();

    // Expire session and navigate to trigger /api/diary 401.
    diaryAuthorized = false;
    await user.click(screen.getByRole("button", { name: "Previous day" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/Your Owner session expired/i);
    expect(screen.getByLabelText("Owner passphrase")).toBeEnabled();
  });

  it("consumes one-shot target date when jumping from Saved Foods Open Diary button to Diary (5B-i)", async () => {
    const user = userEvent.setup();
    const requestedDiaryDates: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/auth/me")) {
        return jsonResponse({ authenticated: true, mode: "owner", configured: true });
      }
      if (url.includes("/api/diary")) {
        const parsed = new URL(url, "http://localhost");
        const dateParam = parsed.searchParams.get("date");
        requestedDiaryDates.push(dateParam ?? "today");
        return jsonResponse(makeEmptyDiaryResponse(dateParam ?? "2026-12-20"));
      }
      if (url.endsWith("/api/settings")) {
        return jsonResponse({
          dailyKcalTarget: 2000,
          dailyProteinTargetG: 150,
          dailyCarbsTargetG: 220,
          dailyFatTargetG: 70,
          dailyWaterTargetMl: 2000,
          timezone: "UTC",
          defaultEstimationMode: "hybrid",
          updatedAt: null,
        });
      }
      if (url.includes("/api/saved-foods")) {
        return jsonResponse({
          items: [
            {
              id: "sf-jump",
              name: "Oats",
              normalizedName: "oats",
              referenceAmount: 100,
              referenceUnit: "g",
              defaultServingAmount: null,
              defaultServingLabel: null,
              kcal: 389,
              proteinG: 16.9,
              carbsG: 66.3,
              fatG: 6.9,
              createdAt: "2026-12-20T08:00:00.000Z",
              updatedAt: "2026-12-20T08:00:00.000Z",
              usageCount: 0,
              lastUsedAt: null,
            },
          ],
        });
      }
      if (url.endsWith("/api/meals") && init?.method === "POST") {
        const rawBody = typeof init.body === "string" ? init.body : "{}";
        const body = JSON.parse(rawBody) as {
          clientRequestId: string;
          entryDate: string;
          mealSlot: "breakfast" | "lunch" | "dinner" | "snack" | null;
          name: string;
          kcal: number;
          proteinG: number;
          carbsG: number;
          fatG: number;
          savedFoodId: string | null;
          loggedAmount: number | null;
          loggedUnit: "g" | "ml" | "serving" | null;
        };
        return jsonResponse(
          {
            id: "meal-jump-1",
            clientRequestId: body.clientRequestId,
            entryDate: body.entryDate,
            loggedAt: "2026-12-18T08:00:00.000Z",
            mealSlot: body.mealSlot,
            name: body.name,
            kcal: body.kcal,
            proteinG: body.proteinG,
            carbsG: body.carbsG,
            fatG: body.fatG,
            source: "saved_food",
            assumption: null,
            rawInput: null,
            createdAt: "2026-12-18T08:00:00.000Z",
            updatedAt: "2026-12-18T08:00:00.000Z",
            savedFoodId: body.savedFoodId,
            loggedAmount: body.loggedAmount,
            loggedUnit: body.loggedUnit,
          },
          201,
        );
      }
      return jsonResponse({ error: "Not found" }, 404);
    });

    render(<App />);
    await screen.findByText("0 / 2000 kcal");

    await user.click(screen.getByRole("button", { name: "Saved Foods" }));
    await screen.findByText("Oats");
    await user.click(screen.getByRole("button", { name: "Log Oats to Diary" }));
    const dateInput = screen.getByLabelText("Diary date");
    await user.clear(dateInput);
    await user.type(dateInput, "2026-12-18");
    await user.click(screen.getByRole("button", { name: "Confirm log" }));

    await user.click(await screen.findByRole("button", { name: "Open Diary" }));
    expect(await screen.findByLabelText("Diary date")).toHaveValue("2026-12-18");

    // Switching away and back to Diary manually opens default today (not pinned to 2026-12-18).
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await screen.findByRole("heading", { name: "Daily Targets" });
    await user.click(screen.getByRole("button", { name: "Diary" }));
    expect(await screen.findByLabelText("Diary date")).toHaveValue("2026-12-20");
    expect(requestedDiaryDates).toEqual(["today", "2026-12-18", "today"]);
  });
});
