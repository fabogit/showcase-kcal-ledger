import type { AuthStatusResponse, LoginSuccessResponse } from "../../shared/auth.ts";
import { ApiError, parseErrorResponse } from "./apiError.ts";

export class AuthApiError extends ApiError {
  constructor(message: string, status: number, retryAfterSeconds?: number) {
    super(message, status, retryAfterSeconds);
    this.name = "AuthApiError";
  }
}

async function parseAuthError(response: Response): Promise<AuthApiError> {
  const error = await parseErrorResponse(response);
  return new AuthApiError(error.message, error.status, error.retryAfterSeconds);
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
    throw await parseAuthError(response);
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
    throw await parseAuthError(response);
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
    throw await parseAuthError(response);
  }
}
