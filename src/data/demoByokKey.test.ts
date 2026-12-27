import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  DEMO_BYOK_KEY_MAX_LENGTH,
  DEMO_BYOK_STORAGE_KEY,
  clearDemoByokKey,
  getDemoByokKey,
  getDemoByokKeyStatus,
  setDemoByokKey,
  validateDemoByokKey,
} from "./demoByokKey.ts";

describe("src/data/demoByokKey", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearDemoByokKey();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("stores, reads, and clears the BYOK key strictly in sessionStorage with zero localStorage access", () => {
    const localSetSpy = vi.spyOn(localStorage, "setItem");
    const localGetSpy = vi.spyOn(localStorage, "getItem");
    const localRemoveSpy = vi.spyOn(localStorage, "removeItem");

    expect(getDemoByokKey()).toBe("");
    expect(getDemoByokKeyStatus()).toEqual({ configured: false, persistence: "none" });

    const saved = setDemoByokKey("  AIzaSyDemoKey12345  ");
    expect(saved).toEqual({ ok: true, persistence: "session" });
    expect(sessionStorage.getItem(DEMO_BYOK_STORAGE_KEY)).toBe("AIzaSyDemoKey12345");
    expect(getDemoByokKey()).toBe("AIzaSyDemoKey12345");
    expect(getDemoByokKeyStatus()).toEqual({ configured: true, persistence: "session" });

    // Reflects external sessionStorage clearing immediately when accessible
    sessionStorage.clear();
    expect(getDemoByokKey()).toBe("");
    expect(getDemoByokKeyStatus()).toEqual({ configured: false, persistence: "none" });

    setDemoByokKey("AIzaSyDemoKey67890");
    clearDemoByokKey();
    expect(sessionStorage.getItem(DEMO_BYOK_STORAGE_KEY)).toBeNull();
    expect(getDemoByokKey()).toBe("");
    expect(getDemoByokKeyStatus()).toEqual({ configured: false, persistence: "none" });

    expect(localSetSpy).not.toHaveBeenCalled();
    expect(localGetSpy).not.toHaveBeenCalled();
    expect(localRemoveSpy).not.toHaveBeenCalled();
  });

  it("rejects empty, whitespace, newline, control, internal-space, non-ASCII, and overlong keys without echoing input", () => {
    const invalidCases = [
      "",
      "    ",
      "abc\ndef",
      "abc\rdef",
      "abc def",
      "abc\tdef",
      "abc\x00def",
      "clave-ñ-123",
      "x".repeat(DEMO_BYOK_KEY_MAX_LENGTH + 1),
    ];

    for (const candidate of invalidCases) {
      const validation = validateDemoByokKey(candidate);
      expect(validation.ok).toBe(false);
      const trimmed = candidate.trim();
      const leaked = !validation.ok && trimmed.length > 0 && validation.error.includes(trimmed);
      expect(leaked).toBe(false);

      const saveResult = setDemoByokKey(candidate);
      expect(saveResult.ok).toBe(false);
    }

    expect(sessionStorage.getItem(DEMO_BYOK_STORAGE_KEY)).toBeNull();
    expect(getDemoByokKey()).toBe("");
  });

  it("falls back to in-RAM memory when sessionStorage throws SecurityError or QuotaExceededError", () => {
    const securityErr = new DOMException("Storage denied", "SecurityError");
    const quotaErr = new DOMException("Quota exceeded", "QuotaExceededError");

    const setSpy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementationOnce(() => {
        throw securityErr;
      })
      .mockImplementationOnce(() => {
        throw quotaErr;
      });

    const firstSave = setDemoByokKey("ram-key-1");
    expect(firstSave).toEqual({ ok: true, persistence: "memory" });
    expect(getDemoByokKey()).toBe("ram-key-1");
    expect(getDemoByokKeyStatus()).toEqual({ configured: true, persistence: "memory" });

    const secondSave = setDemoByokKey("ram-key-2");
    expect(secondSave).toEqual({ ok: true, persistence: "memory" });
    expect(getDemoByokKey()).toBe("ram-key-2");

    clearDemoByokKey();
    expect(getDemoByokKey()).toBe("");
    expect(getDemoByokKeyStatus()).toEqual({ configured: false, persistence: "none" });
    expect(setSpy).toHaveBeenCalledTimes(2);
  });
});
