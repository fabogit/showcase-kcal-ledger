export const DEFAULT_MAX_RESPONSE_BYTES = 512 * 1024;
export const MAX_RETRY_AFTER_SECONDS = 3600;

export class HttpResponseTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HttpResponseTooLargeError";
  }
}

export class HttpTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TimeoutError";
  }
}

/**
 * Checks an error's name safely across Node, Workers, and jsdom runtimes where
 * DOMException may be unavailable or distinct from Error.
 */
export function isErrorWithName(error: unknown, name: string): boolean {
  if (typeof DOMException !== "undefined" && error instanceof DOMException) {
    return error.name === name;
  }
  return error instanceof Error && error.name === name;
}

/**
 * Parses an integer Retry-After header value in seconds, clamped to [0, 3600].
 */
export function parseRetryAfterSeconds(headerValue: string | null): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const trimmed = headerValue.trim();
  if (!/^\d+$/.test(trimmed)) {
    return undefined;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return undefined;
  }
  return Math.min(parsed, MAX_RETRY_AFTER_SECONDS);
}

/**
 * Combines an explicit request timeout with an optional caller AbortSignal,
 * tracking whether the abort originated from timeout expiry vs caller cancellation.
 */
export function createTimeoutController(
  timeoutMs: number,
  callerSignal?: AbortSignal,
  timeoutMessage = "Request timed out.",
): { signal: AbortSignal; isTimedOut: () => boolean; cleanup: () => void } {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new HttpTimeoutError(timeoutMessage));
  }, timeoutMs);

  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason);
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      clearTimeout(timer);
      controller.abort(callerSignal.reason);
      return {
        signal: controller.signal,
        isTimedOut: () => false,
        cleanup: () => undefined,
      };
    }
    callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  }

  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    },
  };
}

/**
 * Reads a Fetch Response body as UTF-8 text while enforcing a strict byte ceiling
 * both via Content-Length pre-check and streaming chunk accounting before JSON parsing.
 */
export async function readBoundedResponseText(
  response: Response,
  maxBytes: number,
  oversizedMessage = "Upstream response exceeded allowed size.",
): Promise<string> {
  const contentLengthHeader = response.headers.get("Content-Length");
  if (contentLengthHeader) {
    const trimmedLength = contentLengthHeader.trim();
    if (/^\d+$/.test(trimmedLength)) {
      const declaredBytes = Number.parseInt(trimmedLength, 10);
      if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
        await response.body?.cancel().catch(() => undefined);
        throw new HttpResponseTooLargeError(oversizedMessage);
      }
    }
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    const parts: string[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new HttpResponseTooLargeError(oversizedMessage);
        }
        parts.push(decoder.decode(value, { stream: true }));
      }
      parts.push(decoder.decode());
      return parts.join("");
    } finally {
      reader.releaseLock();
    }
  }

  const text = await response.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw new HttpResponseTooLargeError(oversizedMessage);
  }
  return text;
}
