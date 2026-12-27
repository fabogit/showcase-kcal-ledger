import { normalizeGeminiModel } from "../shared/estimation.ts";

export interface AppBindings extends Env {
  OWNER_PASSPHRASE_HASH?: string;
  SESSION_SECRET?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}

export interface ConfiguredAuthSecrets {
  passphraseHash: string;
  sessionSecret: string;
}

export interface ConfiguredGeminiConfig {
  apiKey: string;
  model: string;
}

/**
 * Returns non-empty configured auth secrets or null so callers fail closed.
 */
export function getConfiguredAuthSecrets(env: AppBindings): ConfiguredAuthSecrets | null {
  const passphraseHash = env.OWNER_PASSPHRASE_HASH?.trim() ?? "";
  const sessionSecret = env.SESSION_SECRET?.trim() ?? "";
  if (!passphraseHash || !sessionSecret) {
    return null;
  }
  return { passphraseHash, sessionSecret };
}

/**
 * Returns non-empty Gemini API key and validated model ID, or null when unconfigured.
 */
export function getConfiguredGeminiConfig(env: AppBindings): ConfiguredGeminiConfig | null {
  const apiKey = env.GEMINI_API_KEY?.trim() ?? "";
  if (!apiKey) {
    return null;
  }
  return {
    apiKey,
    model: normalizeGeminiModel(env.GEMINI_MODEL),
  };
}
