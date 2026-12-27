import { MAX_GEMINI_API_KEY_LENGTH } from "../../shared/geminiClient.ts";

export const DEMO_BYOK_STORAGE_KEY = "kcal_ledger_demo_gemini_key";
export const DEMO_BYOK_KEY_MAX_LENGTH = MAX_GEMINI_API_KEY_LENGTH;

export type DemoByokKeyPersistence = "session" | "memory" | "none";

export interface DemoByokKeyStatus {
  readonly configured: boolean;
  readonly persistence: DemoByokKeyPersistence;
}

export type DemoByokKeyValidationResult =
  | { readonly ok: true; readonly key: string }
  | { readonly ok: false; readonly error: string };

export type SaveDemoByokKeyResult =
  | { readonly ok: true; readonly persistence: "session" | "memory" }
  | { readonly ok: false; readonly error: string };

const VISIBLE_ASCII_KEY_PATTERN = /^[\x21-\x7E]+$/;

let memoryFallbackKey: string | null = null;
let usingMemoryFallback = false;

/**
 * Validates a visitor-supplied Demo BYOK Gemini API key without ever echoing it in errors.
 */
export function validateDemoByokKey(rawKey: string): DemoByokKeyValidationResult {
  const trimmed = rawKey.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter a Gemini API key." };
  }
  if (trimmed.length > DEMO_BYOK_KEY_MAX_LENGTH) {
    return {
      ok: false,
      error: `Gemini API key must be at most ${DEMO_BYOK_KEY_MAX_LENGTH} characters.`,
    };
  }
  if (!VISIBLE_ASCII_KEY_PATTERN.test(trimmed)) {
    return {
      ok: false,
      error:
        "Gemini API key must contain only visible ASCII characters with no spaces or line breaks.",
    };
  }
  return { ok: true, key: trimmed };
}

/**
 * Reads the Demo BYOK Gemini API key from sessionStorage (or in-RAM fallback when blocked).
 * Never reads localStorage or cookies.
 */
export function getDemoByokKey(): string {
  if (usingMemoryFallback) {
    return memoryFallbackKey ?? "";
  }
  try {
    return window.sessionStorage.getItem(DEMO_BYOK_STORAGE_KEY) ?? "";
  } catch {
    return memoryFallbackKey ?? "";
  }
}

/**
 * Returns non-sensitive configuration status without exposing the raw key string.
 */
export function getDemoByokKeyStatus(): DemoByokKeyStatus {
  if (usingMemoryFallback) {
    return memoryFallbackKey !== null && memoryFallbackKey.length > 0
      ? { configured: true, persistence: "memory" }
      : { configured: false, persistence: "none" };
  }
  try {
    const stored = window.sessionStorage.getItem(DEMO_BYOK_STORAGE_KEY);
    return stored !== null && stored.trim().length > 0
      ? { configured: true, persistence: "session" }
      : { configured: false, persistence: "none" };
  } catch {
    return memoryFallbackKey !== null && memoryFallbackKey.length > 0
      ? { configured: true, persistence: "memory" }
      : { configured: false, persistence: "none" };
  }
}

/**
 * Validates and saves the Demo BYOK Gemini API key strictly in sessionStorage,
 * falling back to in-RAM memory only if sessionStorage throws SecurityError or quota errors.
 */
export function setDemoByokKey(rawKey: string): SaveDemoByokKeyResult {
  const validated = validateDemoByokKey(rawKey);
  if (!validated.ok) {
    return validated;
  }
  try {
    window.sessionStorage.setItem(DEMO_BYOK_STORAGE_KEY, validated.key);
    memoryFallbackKey = null;
    usingMemoryFallback = false;
    return { ok: true, persistence: "session" };
  } catch {
    memoryFallbackKey = validated.key;
    usingMemoryFallback = true;
    return { ok: true, persistence: "memory" };
  }
}

/**
 * Purges the Demo BYOK Gemini API key from both in-RAM fallback and sessionStorage.
 */
export function clearDemoByokKey(): void {
  memoryFallbackKey = null;
  usingMemoryFallback = false;
  try {
    window.sessionStorage.removeItem(DEMO_BYOK_STORAGE_KEY);
  } catch {
    // Ignore storage access errors during cleanup.
  }
}
