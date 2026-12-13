import type { AuthStatusResponse, LoginSuccessResponse } from "../../shared/auth.ts";

export class AuthApiError extends Error {
  readonly status: number;
  readonly retryAfterSeconds?: number;

  constructor(message: string, status: number, retryAfterSeconds?: number) {
    super(message);
    this.name = "AuthApiError";
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

interface ErrorBody {
  error?: string;
  retryAfterSeconds?: number;
}

async function parseErrorResponse(response: Response): Promise<AuthApiError> {
  let payload: ErrorBody | null = null;
  try {
    payload = (await response.json()) as ErrorBody;
  } catch {
    payload = null;
  }

  const retryHeader = response.headers.get("Retry-After");
  const retryFromHeader = retryHeader ? Number.parseInt(retryHeader, 10) : Number.NaN;
  const retryAfterSeconds =
    typeof payload?.retryAfterSeconds === "number"
      ? payload.retryAfterSeconds
      : Number.isFinite(retryFromHeader)
        ? retryFromHeader
        : undefined;

  return new AuthApiError(
    payload?.error ?? `Request failed (${response.status})`,
    response.status,
    retryAfterSeconds,
  );
}

/**
 * Fetches the current Owner authentication status and server secret configuration state.
 */
export async function fetchAuthStatus(): Promise<AuthStatusResponse> {
  const response = await fetch("/api/auth/me", {
    method: "GET",
    credentials: "same-origin",
  });
  if (!response.ok) {
    throw await parseErrorResponse(response);
  }
  return (await response.json()) as AuthStatusResponse;
}

/**
 * Authenticates the Owner using the configured Passphrase and receives an HttpOnly cookie.
 */
export async function loginOwner(passphrase: string): Promise<LoginSuccessResponse> {
  const response = await fetch("/api/auth/login", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ passphrase }),
  });
  if (!response.ok) {
    throw await parseErrorResponse(response);
  }
  return (await response.json()) as LoginSuccessResponse;
}

/**
 * Logs out the Owner session, always sending JSON to satisfy mutating route CSRF/JSON checks.
 */
export async function logoutOwner(): Promise<void> {
  const response = await fetch("/api/auth/logout", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  if (!response.ok) {
    throw await parseErrorResponse(response);
  }
}
