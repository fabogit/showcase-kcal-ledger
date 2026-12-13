import { useCallback, useEffect, useState } from "react";
import { fetchAuthStatus, loginOwner, logoutOwner } from "./data/authClient.ts";
import { LoginView } from "./views/LoginView.tsx";

type SessionState = "loading" | "login" | "owner";
type TabKey = "diary" | "foods" | "settings";

const TAB_LABELS: Record<TabKey, { title: string; summary: string }> = {
  diary: {
    title: "Diary",
    summary: "Daily summary, meal slots, and hydration tracking arrive in Milestone M2.",
  },
  foods: {
    title: "Saved Foods",
    summary: "Reusable personal food templates and portion scaling arrive in Milestone M3.",
  },
  settings: {
    title: "Settings",
    summary: "Daily targets, local IANA time zone, and estimation mode arrive in Issue #3.",
  },
};

function readInitialTheme(): "light" | "dark" {
  if (typeof document !== "undefined") {
    return document.documentElement.classList.contains("dark") ? "dark" : "light";
  }
  return "light";
}

function applyTheme(nextTheme: "light" | "dark"): void {
  const root = document.documentElement;
  root.classList.remove("light", "dark");
  root.classList.add(nextTheme);
  root.style.colorScheme = nextTheme;
  try {
    localStorage.setItem("themePreference", nextTheme);
  } catch {
    // Ignore storage failures in restricted browser contexts.
  }
}

export function App() {
  const [sessionState, setSessionState] = useState<SessionState>("loading");
  const [serverConfigured, setServerConfigured] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusAttempt, setStatusAttempt] = useState(0);
  const [activeTab, setActiveTab] = useState<TabKey>("diary");
  const [theme, setTheme] = useState<"light" | "dark">(readInitialTheme);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetchAuthStatus()
      .then((status) => {
        if (!active) {
          return;
        }
        setStatusError(null);
        setServerConfigured(status.configured);
        setSessionState(status.authenticated ? "owner" : "login");
      })
      .catch(() => {
        if (active) {
          setServerConfigured(true);
          setStatusError("Unable to reach the server. Check your connection and retry.");
          setSessionState("login");
        }
      });

    return () => {
      active = false;
    };
  }, [statusAttempt]);

  const handleRetryStatus = useCallback(() => {
    setSessionState("loading");
    setStatusError(null);
    setStatusAttempt((prev) => prev + 1);
  }, []);

  const handleLogin = useCallback(async (passphrase: string) => {
    await loginOwner(passphrase);
    setLogoutError(null);
    setActiveTab("diary");
    setSessionState("owner");
  }, []);

  const handleLogout = useCallback(async () => {
    if (loggingOut) {
      return;
    }
    setLoggingOut(true);
    setLogoutError(null);
    try {
      await logoutOwner();
      setSessionState("login");
    } catch {
      setLogoutError("Unable to clear server session. Check your connection and try again.");
    } finally {
      setLoggingOut(false);
    }
  }, [loggingOut]);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === "dark" ? "light" : "dark";
      applyTheme(next);
      return next;
    });
  }, []);

  if (sessionState === "loading") {
    return (
      <main className="login-shell">
        <section className="m3-card login-card" aria-busy="true">
          <p className="muted-text">Checking Owner session...</p>
        </section>
      </main>
    );
  }

  if (sessionState === "login") {
    return (
      <LoginView
        configured={serverConfigured}
        statusError={statusError}
        onRetryStatus={handleRetryStatus}
        onLogin={handleLogin}
      />
    );
  }

  const activePanel = TAB_LABELS[activeTab];

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-header-meta">
          <h1 className="app-title">Kcal Ledger</h1>
          <span className="m3-chip">Owner</span>
        </div>

        <div className="app-header-actions">
          <button
            type="button"
            className="m3-btn-outlined"
            onClick={handleToggleTheme}
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          >
            {theme === "dark" ? "Light" : "Dark"}
          </button>
          <button
            type="button"
            className="m3-btn-outlined"
            disabled={loggingOut}
            onClick={() => {
              void handleLogout();
            }}
          >
            {loggingOut ? "Logging out..." : "Log out"}
          </button>
        </div>
      </header>

      <main className="app-main">
        {logoutError ? (
          <div className="m3-banner-error" role="alert">
            {logoutError}
          </div>
        ) : null}

        <section className="m3-card stack-sm" aria-labelledby="active-tab-heading">
          <h2 id="active-tab-heading" className="section-title">
            {activePanel.title}
          </h2>
          <p className="muted-text">{activePanel.summary}</p>
        </section>
      </main>

      <nav className="bottom-nav" aria-label="Primary navigation">
        {(["diary", "foods", "settings"] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            className="bottom-nav-item"
            aria-current={activeTab === tab ? "page" : undefined}
            onClick={() => setActiveTab(tab)}
          >
            {TAB_LABELS[tab].title}
          </button>
        ))}
      </nav>
    </div>
  );
}

export default App;
