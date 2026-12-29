import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiRepository } from "./data/apiRepository.ts";
import { fetchAuthStatus, loginOwner, logoutOwner } from "./data/authClient.ts";
import { clearDemoByokKey } from "./data/demoByokKey.ts";
import { createDemoByokEstimationProvider } from "./data/demoByokProvider.ts";
import { DemoRepository } from "./data/demoRepository.ts";
import type { DataRepository } from "./data/repository.ts";
import { DiaryView } from "./views/DiaryView.tsx";
import { LoginView } from "./views/LoginView.tsx";
import { SavedFoodsView } from "./views/SavedFoodsView.tsx";
import { SettingsView } from "./views/SettingsView.tsx";

type SessionState = "loading" | "login" | "owner" | "demo";
type TabKey = "diary" | "foods" | "settings";

const TAB_TITLES: Record<TabKey, string> = {
  diary: "Diary",
  foods: "Saved Foods",
  settings: "Settings",
};

function readInitialTheme(): "light" | "dark" {
  if (typeof document !== "undefined") {
    return document.documentElement.classList.contains("dark") ? "dark" : "light";
  }
  return "light";
}

function applyThemeToDom(nextTheme: "light" | "dark"): void {
  const root = document.documentElement;
  root.classList.remove("light", "dark");
  root.classList.add(nextTheme);
  root.style.colorScheme = nextTheme;
}

function persistThemePreference(nextTheme: "light" | "dark"): void {
  try {
    localStorage.setItem("themePreference", nextTheme);
  } catch {
    // Ignore storage failures in restricted browser contexts.
  }
}

const SESSION_EXPIRED_NOTICE = "Your Owner session expired. Sign in again to continue.";
const DEMO_RESET_NOTICE = "Demo Sandbox reset to sample data.";

function createDemoRepository(): DemoRepository {
  return new DemoRepository({
    estimationProvider: createDemoByokEstimationProvider(),
  });
}

export function App() {
  const [sessionState, setSessionState] = useState<SessionState>("loading");
  const [serverConfigured, setServerConfigured] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [statusAttempt, setStatusAttempt] = useState(0);
  const [activeTab, setActiveTab] = useState<TabKey>("diary");
  const [pendingDiaryDate, setPendingDiaryDate] = useState<string | undefined>(undefined);
  const [theme, setTheme] = useState<"light" | "dark">(readInitialTheme);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [demoRepository, setDemoRepository] = useState<DemoRepository | null>(null);
  const [demoSessionKey, setDemoSessionKey] = useState(0);
  const [resetNotice, setResetNotice] = useState<string | null>(null);

  const authCheckGenRef = useRef(0);
  const ownerRepository = useMemo(() => new ApiRepository(), []);
  const activeRepository: DataRepository =
    sessionState === "demo" && demoRepository ? demoRepository : ownerRepository;

  useEffect(() => {
    const gen = ++authCheckGenRef.current;
    let active = true;
    fetchAuthStatus()
      .then((status) => {
        if (!active || authCheckGenRef.current !== gen) {
          return;
        }
        setStatusError(null);
        setServerConfigured(status.configured);
        if (status.authenticated) {
          setSessionNotice(null);
          setSessionState("owner");
        } else {
          setSessionState("login");
        }
      })
      .catch(() => {
        if (!active || authCheckGenRef.current !== gen) {
          return;
        }
        setServerConfigured(true);
        setStatusError("Unable to reach the server. Check your connection and retry.");
        setSessionState("login");
      });

    return () => {
      active = false;
    };
  }, [statusAttempt]);

  const handleRetryStatus = useCallback(() => {
    authCheckGenRef.current += 1;
    setSessionState("loading");
    setStatusError(null);
    setSessionNotice(null);
    setStatusAttempt((prev) => prev + 1);
  }, []);

  const handleLogin = useCallback(async (passphrase: string) => {
    await loginOwner(passphrase);
    authCheckGenRef.current += 1;
    clearDemoByokKey();
    setDemoRepository(null);
    setSessionNotice(null);
    setLogoutError(null);
    setResetNotice(null);
    setPendingDiaryDate(undefined);
    setActiveTab("diary");
    setSessionState("owner");
  }, []);

  const handleEnterDemo = useCallback(() => {
    authCheckGenRef.current += 1;
    setDemoRepository(createDemoRepository());
    setDemoSessionKey((prev) => prev + 1);
    setSessionNotice(null);
    setLogoutError(null);
    setResetNotice(null);
    setPendingDiaryDate(undefined);
    setActiveTab("diary");
    setSessionState("demo");
  }, []);

  const handleResetDemo = useCallback(() => {
    setDemoRepository(createDemoRepository());
    setDemoSessionKey((prev) => prev + 1);
    setLogoutError(null);
    setPendingDiaryDate(undefined);
    setResetNotice(DEMO_RESET_NOTICE);
  }, []);

  const handleExitDemo = useCallback(() => {
    clearDemoByokKey();
    setDemoRepository(null);
    setLogoutError(null);
    setResetNotice(null);
    setSessionNotice(null);
    setPendingDiaryDate(undefined);
    setSessionState("login");
  }, []);

  const handleOpenSettings = useCallback(() => {
    setResetNotice(null);
    setActiveTab("settings");
  }, []);

  const handleOpenDiaryDate = useCallback((targetDate: string) => {
    setResetNotice(null);
    setPendingDiaryDate(targetDate);
    setActiveTab("diary");
  }, []);

  const handleConsumePendingDiaryDate = useCallback(() => {
    setPendingDiaryDate(undefined);
  }, []);

  const handleSelectTab = useCallback((tab: TabKey) => {
    setResetNotice(null);
    setActiveTab(tab);
  }, []);

  const handleUnauthorized = useCallback(() => {
    setServerConfigured(true);
    setStatusError(null);
    setLogoutError(null);
    setResetNotice(null);
    setPendingDiaryDate(undefined);
    setSessionNotice(SESSION_EXPIRED_NOTICE);
    setSessionState("login");
  }, []);

  const handleLogout = useCallback(async () => {
    if (loggingOut) {
      return;
    }
    setLoggingOut(true);
    setLogoutError(null);
    try {
      await logoutOwner();
      setSessionNotice(null);
      setResetNotice(null);
      setPendingDiaryDate(undefined);
      setSessionState("login");
    } catch {
      setLogoutError("Unable to clear server session. Check your connection and try again.");
    } finally {
      setLoggingOut(false);
    }
  }, [loggingOut]);

  useEffect(() => {
    applyThemeToDom(theme);
  }, [theme]);

  const handleToggleTheme = useCallback(() => {
    const nextTheme = theme === "dark" ? "light" : "dark";
    persistThemePreference(nextTheme);
    setTheme(nextTheme);
  }, [theme]);

  if (sessionState === "loading") {
    return (
      <main className="login-shell">
        <section className="m3-card login-card" aria-busy="true">
          <output className="muted-text">Checking Owner session...</output>
        </section>
      </main>
    );
  }

  if (sessionState === "login") {
    return (
      <LoginView
        configured={serverConfigured}
        statusError={statusError}
        sessionNotice={sessionNotice}
        onRetryStatus={handleRetryStatus}
        onLogin={handleLogin}
        onEnterDemo={handleEnterDemo}
      />
    );
  }

  const isDemo = sessionState === "demo";
  const viewKey = isDemo ? `demo-${demoSessionKey}` : "owner";
  const scopedOnUnauthorized = isDemo ? undefined : handleUnauthorized;

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-header-meta">
          <h1 className="app-title">Kcal Ledger</h1>
          <span className={isDemo ? "m3-chip m3-chip-warning" : "m3-chip"}>
            {isDemo ? "Demo" : "Owner"}
          </span>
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
          {isDemo ? null : (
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
          )}
        </div>
      </header>

      {isDemo ? (
        <section className="demo-banner" aria-label="Demo Sandbox notice">
          <p className="demo-banner-text">Demo Sandbox — Changes live in memory only</p>
          <div className="demo-banner-actions">
            <button type="button" className="m3-btn-outlined" onClick={handleResetDemo}>
              Reset Demo
            </button>
            <button type="button" className="m3-btn-outlined" onClick={handleExitDemo}>
              Exit Demo
            </button>
          </div>
          {resetNotice ? <output className="demo-reset-notice">{resetNotice}</output> : null}
        </section>
      ) : null}

      <main className="app-main">
        {logoutError ? (
          <div className="m3-banner-error" role="alert">
            {logoutError}
          </div>
        ) : null}

        <div key={viewKey} className="stack-md">
          {activeTab === "diary" ? (
            <DiaryView
              repository={activeRepository}
              onUnauthorized={scopedOnUnauthorized}
              initialDate={pendingDiaryDate}
              onConsumeInitialDate={handleConsumePendingDiaryDate}
              onOpenSettings={handleOpenSettings}
            />
          ) : activeTab === "settings" ? (
            <SettingsView
              repository={activeRepository}
              loggingOut={isDemo ? false : loggingOut}
              onLogout={isDemo ? handleExitDemo : handleLogout}
              onUnauthorized={scopedOnUnauthorized}
            />
          ) : (
            <SavedFoodsView
              repository={activeRepository}
              onUnauthorized={scopedOnUnauthorized}
              onOpenDiary={handleOpenDiaryDate}
              onOpenSettings={handleOpenSettings}
            />
          )}
        </div>
      </main>

      <nav className="bottom-nav" aria-label="Primary navigation">
        {(["diary", "foods", "settings"] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            className="bottom-nav-item"
            aria-current={activeTab === tab ? "page" : undefined}
            onClick={() => handleSelectTab(tab)}
          >
            {TAB_TITLES[tab]}
          </button>
        ))}
      </nav>
    </div>
  );
}

export default App;
