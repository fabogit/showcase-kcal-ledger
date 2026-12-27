import {
  ESTIMATION_TIMEOUT_MS,
  GEMINI_API_REVISION_HEADER,
  GEMINI_INTERACTIONS_ENDPOINT,
  EstimationProviderError,
  buildGeminiEstimationJsonSchema,
  extractInteractionOutputText,
} from "./estimation.ts";

export interface GeminiStructuredRequest {
  readonly model: string;
  readonly systemInstruction: string;
  readonly input: string;
  readonly signal?: AbortSignal;
}

export interface GeminiStructuredClient {
  generateJson(request: GeminiStructuredRequest): Promise<string>;
}

export interface CreateGeminiFetchClientOptions {
  readonly apiKey: string;
  readonly timeoutMs?: number;
  readonly endpoint?: string;
  readonly fetchImpl?: typeof fetch;
  readonly missingApiKeyMessage?: string;
  readonly maxResponseBytes?: number;
  readonly browserFetch?: boolean;
}

const MAX_RETRY_AFTER_SECONDS = 3600;
const VISIBLE_ASCII_KEY_PATTERN = /^[\x21-\x7E]+$/;
const DEFAULT_MISSING_API_KEY_MESSAGE = "AI estimation is not configured on this server.";
const OVERSIZED_RESPONSE_MESSAGE = "AI estimation returned an oversized response.";
const GEMINI_RESPONSE_SCHEMA = buildGeminiEstimationJsonSchema();

export const MAX_GEMINI_RESPONSE_BYTES = 512 * 1024;
export const MAX_GEMINI_API_KEY_LENGTH = 256;

function parseRetryAfterSeconds(headerValue: string | null): number | undefined {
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

function isErrorWithName(error: unknown, name: string): boolean {
  return error instanceof Error && error.name === name;
}

function createTimeoutController(
  timeoutMs: number,
  callerSignal?: AbortSignal,
): { signal: AbortSignal; isTimedOut: () => boolean; cleanup: () => void } {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    const err = new Error("Estimation request timed out.");
    err.name = "TimeoutError";
    controller.abort(err);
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

async function readBoundedResponseText(response: Response, maxBytes: number): Promise<string> {
  const contentLengthHeader = response.headers.get("Content-Length");
  if (contentLengthHeader) {
    const trimmedLength = contentLengthHeader.trim();
    if (/^\d+$/.test(trimmedLength)) {
      const declaredBytes = Number.parseInt(trimmedLength, 10);
      if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
        void response.body?.cancel().catch(() => undefined);
        throw new EstimationProviderError("invalid_output", OVERSIZED_RESPONSE_MESSAGE);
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
          throw new EstimationProviderError("invalid_output", OVERSIZED_RESPONSE_MESSAGE);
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
    throw new EstimationProviderError("invalid_output", OVERSIZED_RESPONSE_MESSAGE);
  }
  return text;
}

/**
 * Thin Web-Standard fetch client for POST https://generativelanguage.googleapis.com/v1/interactions
 * using store: false, minimal thinking, and Zod v4 JSON Schema structured output (D2-b).
 * Shared between Cloudflare Workers and browser BYOK Demo Sandbox (#9) with zero dependencies.
 */
export function createGeminiFetchClient(
  options: CreateGeminiFetchClientOptions,
): GeminiStructuredClient {
  const apiKey = options.apiKey.trim();
  const timeoutMs = options.timeoutMs ?? ESTIMATION_TIMEOUT_MS;
  const endpoint = options.endpoint ?? GEMINI_INTERACTIONS_ENDPOINT;
  const fetchImpl = options.fetchImpl ?? fetch;
  const missingApiKeyMessage = options.missingApiKeyMessage ?? DEFAULT_MISSING_API_KEY_MESSAGE;
  const maxResponseBytes = options.maxResponseBytes ?? MAX_GEMINI_RESPONSE_BYTES;
  const browserFetch = options.browserFetch ?? false;

  return {
    async generateJson(request: GeminiStructuredRequest): Promise<string> {
      if (!apiKey) {
        throw new EstimationProviderError("missing_api_key", missingApiKeyMessage);
      }
      if (apiKey.length > MAX_GEMINI_API_KEY_LENGTH || !VISIBLE_ASCII_KEY_PATTERN.test(apiKey)) {
        throw new EstimationProviderError(
          "invalid_api_key",
          "Gemini API key format is invalid. Check your key and try again.",
        );
      }

      const { signal, isTimedOut, cleanup } = createTimeoutController(timeoutMs, request.signal);
      try {
        const baseInit: RequestInit = {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
            "Api-Revision": GEMINI_API_REVISION_HEADER,
          },
          body: JSON.stringify({
            model: request.model,
            system_instruction: request.systemInstruction,
            input: request.input,
            store: false,
            generation_config: {
              thinking_level: "minimal",
            },
            response_format: {
              type: "text",
              mime_type: "application/json",
              schema: GEMINI_RESPONSE_SCHEMA,
            },
          }),
          signal,
        };

        let response: Response;
        if (browserFetch) {
          const browserInit = {
            ...baseInit,
            credentials: "omit" as const,
            referrerPolicy: "no-referrer" as const,
          };
          response = await fetchImpl(endpoint, browserInit);
        } else {
          response = await fetchImpl(endpoint, baseInit);
        }

        if (!response.ok) {
          void response.body?.cancel().catch(() => undefined);
          if (response.status === 429) {
            throw new EstimationProviderError(
              "rate_limited",
              "AI estimation quota exceeded. Try again shortly or add manually.",
              parseRetryAfterSeconds(response.headers.get("Retry-After")),
              429,
            );
          }
          if (response.status === 503 || response.status >= 500) {
            throw new EstimationProviderError(
              "upstream_unavailable",
              "AI estimation service is temporarily unavailable.",
              undefined,
              response.status,
            );
          }
          throw new EstimationProviderError(
            "upstream_unavailable",
            "AI estimation request was rejected.",
            undefined,
            response.status,
          );
        }

        let payload: unknown;
        try {
          const rawText = await readBoundedResponseText(response, maxResponseBytes);
          payload = JSON.parse(rawText);
        } catch (parseError: unknown) {
          if (parseError instanceof EstimationProviderError) {
            throw parseError;
          }
          throw new EstimationProviderError(
            "invalid_output",
            "AI estimation returned an invalid response.",
          );
        }

        const outputText = extractInteractionOutputText(payload);
        if (!outputText) {
          throw new EstimationProviderError(
            "invalid_output",
            "AI estimation returned an empty response.",
          );
        }
        return outputText;
      } catch (error) {
        if (error instanceof EstimationProviderError) {
          throw error;
        }
        if (request.signal?.aborted && !isTimedOut()) {
          throw request.signal.reason !== undefined ? request.signal.reason : error;
        }
        if (isTimedOut() || isErrorWithName(error, "TimeoutError")) {
          throw new EstimationProviderError(
            "timeout",
            "AI estimation timed out. Try again or add manually.",
          );
        }
        if (isErrorWithName(error, "AbortError")) {
          throw error;
        }
        throw new EstimationProviderError(
          "upstream_unavailable",
          "Unable to reach the AI estimation service.",
        );
      } finally {
        cleanup();
      }
    },
  };
}
