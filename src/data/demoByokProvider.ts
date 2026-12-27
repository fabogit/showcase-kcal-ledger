import {
  DEFAULT_GEMINI_MODEL,
  EstimationProviderError,
  type EstimationContext,
  type EstimationProvider,
  type EstimationRequest,
  type EstimationResponse,
} from "../../shared/estimation.ts";
import { createGeminiFetchClient } from "../../shared/geminiClient.ts";
import { GEMINI_PROVIDER_ID, GeminiEstimationProvider } from "../../shared/geminiProvider.ts";
import { getDemoByokKey, validateDemoByokKey } from "./demoByokKey.ts";

export const MISSING_DEMO_BYOK_KEY_MESSAGE =
  "Live AI estimation in Demo Sandbox requires your own temporary Gemini API key. Add one in Settings (stored in sessionStorage only), use Saved Foods in Hybrid mode, or add your meal manually below.";

const INVALID_DEMO_KEY_FORMAT_MESSAGE =
  "Your saved Gemini API key format is invalid. Replace it in Settings or add your meal manually below.";

const DEMO_NETWORK_ERROR_MESSAGE =
  "Unable to reach the Google Gemini API directly from your browser. Check your network connection or CORS restrictions, or add your meal manually below.";

export interface DemoByokEstimationProviderOptions {
  readonly getApiKey?: () => string;
  readonly model?: string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly endpoint?: string;
  readonly maxResponseBytes?: number;
}

/**
 * Client-side BYOK Gemini EstimationProvider for Demo Sandbox (#9).
 * Reads the visitor key lazily from sessionStorage/RAM on every estimate() call so
 * Save/Remove in Settings takes effect immediately without recreating DemoRepository.
 */
export function createDemoByokEstimationProvider(
  options: DemoByokEstimationProviderOptions = {},
): EstimationProvider {
  const getApiKey = options.getApiKey ?? getDemoByokKey;
  const model = options.model ?? DEFAULT_GEMINI_MODEL;

  return {
    id: GEMINI_PROVIDER_ID,
    async estimate(
      request: EstimationRequest,
      context?: EstimationContext,
    ): Promise<EstimationResponse> {
      const rawKey = getApiKey();
      const trimmedKey = rawKey.trim();
      if (!trimmedKey) {
        throw new EstimationProviderError("missing_api_key", MISSING_DEMO_BYOK_KEY_MESSAGE);
      }

      const validated = validateDemoByokKey(trimmedKey);
      if (!validated.ok) {
        throw new EstimationProviderError("invalid_api_key", INVALID_DEMO_KEY_FORMAT_MESSAGE);
      }

      const client = createGeminiFetchClient({
        apiKey: validated.key,
        fetchImpl: options.fetchImpl,
        timeoutMs: options.timeoutMs,
        endpoint: options.endpoint,
        maxResponseBytes: options.maxResponseBytes,
        missingApiKeyMessage: MISSING_DEMO_BYOK_KEY_MESSAGE,
        browserFetch: true,
      });

      const provider = new GeminiEstimationProvider({ client, model });
      try {
        return await provider.estimate(request, context);
      } catch (error: unknown) {
        if (error instanceof EstimationProviderError) {
          if (
            error.code === "upstream_unavailable" &&
            (error.upstreamStatus === 400 ||
              error.upstreamStatus === 401 ||
              error.upstreamStatus === 403)
          ) {
            throw new EstimationProviderError(
              "invalid_api_key",
              `Your Gemini API key was rejected (HTTP ${error.upstreamStatus}). Check or replace it in Settings (and verify HTTP referrer restrictions if using 403), or add your meal manually below.`,
              undefined,
              error.upstreamStatus,
            );
          }
          if (error.code === "upstream_unavailable" && error.upstreamStatus === undefined) {
            throw new EstimationProviderError("upstream_unavailable", DEMO_NETWORK_ERROR_MESSAGE);
          }
        }
        throw error;
      }
    },
  };
}
