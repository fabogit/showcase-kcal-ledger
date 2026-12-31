import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  HttpResponseTooLargeError,
  createTimeoutController,
  isErrorWithName,
  parseRetryAfterSeconds,
  readBoundedResponseText,
} from "./httpClient.ts";

describe("shared/httpClient", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("parses integer Retry-After values and clamps to 3600 seconds", () => {
    expect(parseRetryAfterSeconds(null)).toBeUndefined();
    expect(parseRetryAfterSeconds("")).toBeUndefined();
    expect(parseRetryAfterSeconds("Wed, 21 Oct 2026 07:28:00 GMT")).toBeUndefined();
    expect(parseRetryAfterSeconds("-5")).toBeUndefined();
    expect(parseRetryAfterSeconds("0")).toBe(0);
    expect(parseRetryAfterSeconds("42")).toBe(42);
    expect(parseRetryAfterSeconds(" 9000 ")).toBe(3600);
  });

  it("distinguishes timeout abort from caller abort", () => {
    vi.useFakeTimers();
    const caller = new AbortController();
    const timeout = createTimeoutController(500, caller.signal, "Timed out test.");

    vi.advanceTimersByTime(500);
    expect(timeout.isTimedOut()).toBe(true);
    expect(timeout.signal.aborted).toBe(true);
    expect(isErrorWithName(timeout.signal.reason, "TimeoutError")).toBe(true);
    timeout.cleanup();

    const caller2 = new AbortController();
    const timeout2 = createTimeoutController(500, caller2.signal, "Timed out test.");
    caller2.abort(new Error("Caller cancelled"));
    expect(timeout2.isTimedOut()).toBe(false);
    expect(timeout2.signal.aborted).toBe(true);
    timeout2.cleanup();

    const alreadyAborted = new AbortController();
    alreadyAborted.abort(new Error("Pre-aborted"));
    const timeout3 = createTimeoutController(500, alreadyAborted.signal);
    expect(timeout3.isTimedOut()).toBe(false);
    expect(timeout3.signal.aborted).toBe(true);
    timeout3.cleanup();
  });

  it("enforces Content-Length pre-check and streaming byte cap across UTF-8 chunks", async () => {
    const declaredTooLarge = new Response("ok", {
      headers: { "Content-Length": "100" },
    });
    await expect(readBoundedResponseText(declaredTooLarge, 50, "Too big")).rejects.toBeInstanceOf(
      HttpResponseTooLargeError,
    );

    const encoder = new TextEncoder();
    const chunks = [encoder.encode("hello "), encoder.encode("🍎"), encoder.encode(" world")];
    const streaming = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) {
            controller.enqueue(chunk);
          }
          controller.close();
        },
      }),
    );
    await expect(readBoundedResponseText(streaming, 64)).resolves.toBe("hello 🍎 world");

    const streamingOverflow = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode("123456"));
          controller.enqueue(encoder.encode("7890"));
          controller.close();
        },
      }),
    );
    await expect(readBoundedResponseText(streamingOverflow, 8, "Overflow")).rejects.toBeInstanceOf(
      HttpResponseTooLargeError,
    );
  });
});
