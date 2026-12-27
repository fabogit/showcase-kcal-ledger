import {
  ESTIMATION_TIMEOUT_MS,
  GEMINI_API_REVISION_HEADER,
  GEMINI_INTERACTIONS_ENDPOINT,
  EstimationProviderError,
  buildGeminiEstimationJsonSchema,
  extractInteractionOutputText,
} from "../../shared/estimation.ts";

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
}

const MAX_RETRY_AFTER_SECONDS = 3600;
const GEMINI_RESPONSE_SCHEMA = buildGeminiEstimationJsonSchema();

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

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

function createTimeoutController(
  timeoutMs: number,
  callerSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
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
      return { signal: controller.signal, cleanup: () => undefined };
    }
    callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    },
  };
}

/**
 * Thin Web-Standard fetch client for POST https://generativelanguage.googleapis.com/v1/interactions
 * using store: false, minimal thinking, and Zod v4 JSON Schema structured output (D2-b).
 * Compatible with Cloudflare Workers and browser BYOK Demo Sandbox (#9) with zero dependencies.
 */
export function createGeminiFetchClient(
  options: CreateGeminiFetchClientOptions,
): GeminiStructuredClient {
  const apiKey = options.apiKey.trim();
  const timeoutMs = options.timeoutMs ?? ESTIMATION_TIMEOUT_MS;
  const endpoint = options.endpoint ?? GEMINI_INTERACTIONS_ENDPOINT;
  const fetchImpl = options.fetchImpl ?? fetch;

  return {
    async generateJson(request: GeminiStructuredRequest): Promise<string> {
      if (!apiKey) {
        throw new EstimationProviderError(
          "missing_api_key",
          "AI estimation is not configured on this server.",
        );
      }

      const { signal, cleanup } = createTimeoutController(timeoutMs, request.signal);
      try {
        const response = await fetchImpl(endpoint, {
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
        });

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
          payload = await response.json();
        } catch {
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
        if (isAbortError(error) || signal.aborted) {
          throw new EstimationProviderError(
            "timeout",
            "AI estimation timed out. Try again or add manually.",
          );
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
