import { useState, type FormEvent } from "react";
import { AuthApiError } from "../data/authClient.ts";

export interface LoginViewProps {
  configured: boolean;
  statusError?: string | null;
  sessionNotice?: string | null;
  onRetryStatus?: () => void;
  onLogin: (passphrase: string) => Promise<void>;
  onEnterDemo: () => void;
}

function formatLoginError(error: unknown): string {
  if (error instanceof AuthApiError) {
    if (error.status === 429 && error.retryAfterSeconds) {
      const unit = error.retryAfterSeconds === 1 ? "second" : "seconds";
      return `Too many failed attempts. Wait ${error.retryAfterSeconds} ${unit} before trying again.`;
    }
    return error.message;
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return "Unable to unlock ledger. Check your connection and try again.";
}

export function LoginView({
  configured,
  statusError = null,
  sessionNotice = null,
  onRetryStatus,
  onLogin,
  onEnterDemo,
}: LoginViewProps) {
  const [passphrase, setPassphrase] = useState("");
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const formDisabled = submitting || !configured || Boolean(statusError);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (formDisabled) {
      return;
    }
    if (!passphrase) {
      setErrorMessage("Enter your Owner passphrase to unlock.");
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    try {
      await onLogin(passphrase);
      setPassphrase("");
    } catch (error) {
      setErrorMessage(formatLoginError(error));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="login-shell">
      <section className="m3-card login-card stack-md" aria-labelledby="login-heading">
        <div className="stack-sm">
          <h1 id="login-heading" className="app-title">
            Kcal Ledger
          </h1>
          <p className="muted-text">
            Personal calorie, macronutrient, and hydration ledger. Unlock with your Owner
            passphrase.
          </p>
        </div>

        {statusError ? (
          <div className="m3-banner-error stack-sm" role="alert">
            <span>{statusError}</span>
            {onRetryStatus ? (
              <div>
                <button type="button" className="m3-btn-outlined" onClick={onRetryStatus}>
                  Retry
                </button>
              </div>
            ) : null}
          </div>
        ) : !configured ? (
          <div className="m3-banner-warning" role="alert">
            Server authentication secrets are not configured. Set <code>OWNER_PASSPHRASE_HASH</code>{" "}
            and <code>SESSION_SECRET</code> via <code>node scripts/hash-passphrase.mjs</code> before
            signing in.
          </div>
        ) : sessionNotice ? (
          <output className="m3-banner-warning">{sessionNotice}</output>
        ) : null}

        <form
          className="stack-md"
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
        >
          <div className="stack-sm">
            <label htmlFor="owner-passphrase">Owner passphrase</label>
            <div className="m3-field-group">
              <input
                id="owner-passphrase"
                name="passphrase"
                type={showPassphrase ? "text" : "password"}
                autoComplete="current-password"
                className="m3-input"
                value={passphrase}
                onChange={(event) => setPassphrase(event.target.value)}
                disabled={formDisabled}
                aria-invalid={Boolean(errorMessage) || undefined}
                aria-describedby={errorMessage ? "owner-passphrase-error" : undefined}
                placeholder="Enter your passphrase"
              />
              <button
                type="button"
                className="m3-btn-outlined"
                aria-pressed={showPassphrase}
                aria-label={showPassphrase ? "Hide passphrase" : "Show passphrase"}
                onClick={() => setShowPassphrase((prev) => !prev)}
                disabled={formDisabled}
              >
                {showPassphrase ? "Hide" : "Show"}
              </button>
            </div>
          </div>

          {errorMessage ? (
            <div id="owner-passphrase-error" className="m3-banner-error" role="alert">
              {errorMessage}
            </div>
          ) : null}

          <button type="submit" className="m3-btn-filled" disabled={formDisabled}>
            {submitting ? "Unlocking..." : "Unlock ledger"}
          </button>
        </form>

        <hr className="m3-divider" />

        <div className="stack-sm">
          <button
            type="button"
            className="m3-btn-tonal"
            disabled={submitting}
            onClick={onEnterDemo}
          >
            Enter Demo Sandbox
          </button>
          <p className="muted-text">
            Runs strictly in memory with sample data. No credentials required and zero access to the
            Owner ledger.
          </p>
        </div>
      </section>
    </main>
  );
}
