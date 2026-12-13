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
    expect(screen.getByRole("heading", { name: "Saved Foods" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByRole("heading", { name: "Settings" })).toBeInTheDocument();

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
});
