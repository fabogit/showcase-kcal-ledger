export type ApiFieldErrors = Partial<Record<string, string>>;

export class ApiError extends Error {
  readonly status: number;
  readonly retryAfterSeconds?: number;
  readonly fieldErrors?: ApiFieldErrors;
  readonly code?: string;

  constructor(
    message: string,
    status: number,
    retryAfterSeconds?: number,
    fieldErrors?: ApiFieldErrors,
    code?: string,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
    this.fieldErrors = fieldErrors;
    this.code = code;
  }
}

interface ErrorBody {
  error?: unknown;
  retryAfterSeconds?: unknown;
  fieldErrors?: unknown;
  code?: unknown;
}

function parseFieldErrors(raw: unknown): ApiFieldErrors | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }

  const parsed: ApiFieldErrors = {};
  let hasEntry = false;
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string" && value.length > 0) {
      parsed[key] = value;
      hasEntry = true;
    }
  }
  return hasEntry ? parsed : undefined;
}

/**
 * Parses a non-OK Fetch Response into a structured ApiError preserving HTTP status,
 * Retry-After metadata, and optional field-level validation errors.
 */
export async function parseErrorResponse(response: Response): Promise<ApiError> {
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

  const message =
    typeof payload?.error === "string" && payload.error.length > 0
      ? payload.error
      : `Request failed (${response.status})`;

  const fieldErrors = parseFieldErrors(payload?.fieldErrors);
  const code =
    typeof payload?.code === "string" && payload.code.length > 0 ? payload.code : undefined;

  return new ApiError(message, response.status, retryAfterSeconds, fieldErrors, code);
}
