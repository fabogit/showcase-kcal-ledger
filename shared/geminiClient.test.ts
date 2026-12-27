import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  DEFAULT_GEMINI_MODEL,
  GEMINI_API_REVISION_HEADER,
  GEMINI_INTERACTIONS_ENDPOINT,
} from "./estimation.ts";
import { MAX_GEMINI_RESPONSE_BYTES, createGeminiFetchClient } from "./geminiClient.ts";
import {
  createGeminiFetchClient as createWorkerGeminiFetchClient,
  type GeminiStructuredClient as WorkerGeminiStructuredClient,
} from "../worker/estimation/geminiClient.ts";
import {
  GEMINI_PROVIDER_ID as WORKER_GEMINI_PROVIDER_ID,
  GeminiEstimationProvider as WorkerGeminiEstimationProvider,
} from "../worker/estimation/providers.ts";
import { GEMINI_PROVIDER_ID, GeminiEstimationProvider } from "./geminiProvider.ts";

function makeOkResponse(jsonText: string, headers?: Record<string, string>): Response {
  return new Response(
    JSON.stringify({
      id: "inter-1",
      object: "interaction",
      status: "completed",
      steps: [{ type: "model_output", content: [{ type: "text", text: jsonText }] }],
    }),
    {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        ...headers,
      },
    },
  );
}

describe("shared/geminiClient", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("keeps Worker re-exports identical to shared implementations", () => {
    expect(createWorkerGeminiFetchClient).toBe(createGeminiFetchClient);
    expect(WORKER_GEMINI_PROVIDER_ID).toBe(GEMINI_PROVIDER_ID);
    expect(WorkerGeminiEstimationProvider).toBe(GeminiEstimationProvider);
    const client: WorkerGeminiStructuredClient = createWorkerGeminiFetchClient({ apiKey: "abc" });
    expect(typeof client.generateJson).toBe("function");
  });

  it("omits credentials and referrerPolicy on Worker calls and sets them only when browserFetch is true", async () => {
    const fetchSpy = vi.fn<typeof fetch>(async () =>
      makeOkResponse('{"items":[],"waterMl":0,"inferredMealSlot":null}'),
    );

    const workerClient = createGeminiFetchClient({
      apiKey: "worker-key-123",
      fetchImpl: fetchSpy,
    });
    await workerClient.generateJson({
      model: DEFAULT_GEMINI_MODEL,
      systemInstruction: "sys",
      input: "user",
    });

    const [workerUrl, workerInit] = fetchSpy.mock.calls[0] ?? [];
    expect(workerUrl).toBe(GEMINI_INTERACTIONS_ENDPOINT);
    expect(typeof workerUrl === "string" ? workerUrl : "").not.toContain("?key=");
    expect(workerInit).not.toHaveProperty("credentials");
    expect(workerInit).not.toHaveProperty("referrerPolicy");
    const workerHeaders = workerInit?.headers as Record<string, string>;
    expect(workerHeaders["x-goog-api-key"]).toBe("worker-key-123");
    expect(workerHeaders["Api-Revision"]).toBe(GEMINI_API_REVISION_HEADER);

    const browserClient = createGeminiFetchClient({
      apiKey: "browser-key-456",
      fetchImpl: fetchSpy,
      browserFetch: true,
    });
    await browserClient.generateJson({
      model: DEFAULT_GEMINI_MODEL,
      systemInstruction: "sys",
      input: "user",
    });

    const [browserUrl, browserInit] = fetchSpy.mock.calls[1] ?? [];
    expect(browserUrl).toBe(GEMINI_INTERACTIONS_ENDPOINT);
    expect(typeof browserUrl === "string" ? browserUrl : "").not.toContain("?key=");
    expect(browserInit).toMatchObject({
      method: "POST",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    const browserHeaders = browserInit?.headers as Record<string, string>;
    expect(browserHeaders["x-goog-api-key"]).toBe("browser-key-456");
    expect(browserHeaders["Api-Revision"]).toBe(GEMINI_API_REVISION_HEADER);
    const body = JSON.parse(
      typeof browserInit?.body === "string" ? browserInit.body : "",
    ) as Record<string, unknown>;
    expect(body.store).toBe(false);
    expect(body.generation_config).toEqual({ thinking_level: "minimal" });
  });

  it("supports custom missingApiKeyMessage and rejects invalid header characters before fetch", async () => {
    const fetchSpy = vi.fn<typeof fetch>();

    const emptyClient = createGeminiFetchClient({
      apiKey: "   ",
      fetchImpl: fetchSpy,
      missingApiKeyMessage: "Add a Demo key in Settings.",
    });
    await expect(
      emptyClient.generateJson({ model: DEFAULT_GEMINI_MODEL, systemInstruction: "", input: "" }),
    ).rejects.toMatchObject({
      code: "missing_api_key",
      message: "Add a Demo key in Settings.",
    });

    const badKeys = ["key\nwith-newline", "key with space", "key-🚀-unicode", "a".repeat(257)];
    for (const badKey of badKeys) {
      const client = createGeminiFetchClient({ apiKey: badKey, fetchImpl: fetchSpy });
      const err = await client
        .generateJson({ model: DEFAULT_GEMINI_MODEL, systemInstruction: "", input: "" })
        .catch((caught: unknown) => caught);
      expect(err).toMatchObject({ code: "invalid_api_key" });
      expect((err as Error).message).not.toContain(badKey);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("distinguishes caller abort (rethrows reason) from internal TimeoutError (504)", async () => {
    const customReason = new Error("user switched tabs");
    const callerController = new AbortController();
    const fetchAbort = vi.fn<typeof fetch>(async (_url, init) => {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason ?? new DOMException("Aborted", "AbortError"));
        });
      });
    });

    const abortClient = createGeminiFetchClient({
      apiKey: "valid-key",
      fetchImpl: fetchAbort,
      timeoutMs: 10_000,
    });
    const abortPromise = abortClient.generateJson({
      model: DEFAULT_GEMINI_MODEL,
      systemInstruction: "sys",
      input: "user",
      signal: callerController.signal,
    });
    callerController.abort(customReason);
    await expect(abortPromise).rejects.toBe(customReason);

    vi.useFakeTimers();
    const timeoutClient = createGeminiFetchClient({
      apiKey: "valid-key",
      fetchImpl: fetchAbort,
      timeoutMs: 50,
    });
    const timeoutPromise = timeoutClient.generateJson({
      model: DEFAULT_GEMINI_MODEL,
      systemInstruction: "sys",
      input: "user",
    });
    vi.advanceTimersByTime(60);
    await expect(timeoutPromise).rejects.toMatchObject({ code: "timeout" });
  });

  it("propagates mid-stream caller abort and mid-stream TimeoutError without wrapping as invalid_output", async () => {
    const midStreamReason = new Error("aborted mid-stream");
    const callerController = new AbortController();

    const midAbortClient = createGeminiFetchClient({
      apiKey: "valid-key",
      timeoutMs: 10_000,
      fetchImpl: async (_url, init) => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"status":"com'));
            init?.signal?.addEventListener("abort", () => {
              controller.error(init.signal?.reason ?? new DOMException("Aborted", "AbortError"));
            });
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    });

    const abortPromise = midAbortClient.generateJson({
      model: DEFAULT_GEMINI_MODEL,
      systemInstruction: "sys",
      input: "user",
      signal: callerController.signal,
    });
    await Promise.resolve();
    callerController.abort(midStreamReason);
    await expect(abortPromise).rejects.toBe(midStreamReason);

    vi.useFakeTimers();
    const midTimeoutClient = createGeminiFetchClient({
      apiKey: "valid-key",
      timeoutMs: 50,
      fetchImpl: async (_url, init) => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"status":"com'));
            init?.signal?.addEventListener("abort", () => {
              controller.error(init.signal?.reason ?? new Error("Timeout"));
            });
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    });

    const timeoutPromise = midTimeoutClient.generateJson({
      model: DEFAULT_GEMINI_MODEL,
      systemInstruction: "sys",
      input: "user",
    });
    await Promise.resolve();
    vi.advanceTimersByTime(60);
    await expect(timeoutPromise).rejects.toMatchObject({ code: "timeout" });
  });

  it("enforces 512 KiB response body cap via Content-Length, streaming chunks, and text fallback", async () => {
    const cancelSpy = vi.fn<() => Promise<void>>(async () => undefined);

    // 1. Oversized Content-Length header
    const headerClient = createGeminiFetchClient({
      apiKey: "valid-key",
      fetchImpl: async () =>
        new Response('{"status":"completed"}', {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Content-Length": String(MAX_GEMINI_RESPONSE_BYTES + 1),
          },
        }),
    });
    await expect(
      headerClient.generateJson({ model: DEFAULT_GEMINI_MODEL, systemInstruction: "", input: "" }),
    ).rejects.toMatchObject({
      code: "invalid_output",
      message: expect.stringMatching(/oversized/i),
    });

    // 2. Oversized chunked stream without Content-Length
    const streamClient = createGeminiFetchClient({
      apiKey: "valid-key",
      maxResponseBytes: 64,
      fetchImpl: async () => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(40).fill(97));
            controller.enqueue(new Uint8Array(40).fill(98));
          },
          cancel: cancelSpy,
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    });
    await expect(
      streamClient.generateJson({ model: DEFAULT_GEMINI_MODEL, systemInstruction: "", input: "" }),
    ).rejects.toMatchObject({
      code: "invalid_output",
      message: expect.stringMatching(/oversized/i),
    });
    expect(cancelSpy).toHaveBeenCalledTimes(1);

    // 3. Fallback when response.body is absent in a mocked Response stub
    const stubResponse = {
      ok: true,
      status: 200,
      headers: new Headers({ "Content-Type": "application/json" }),
      body: null,
      text: async () => "🍎".repeat(20), // 80 UTF-8 bytes
    } as Response;
    const fallbackClient = createGeminiFetchClient({
      apiKey: "valid-key",
      maxResponseBytes: 64,
      fetchImpl: async () => stubResponse,
    });
    await expect(
      fallbackClient.generateJson({
        model: DEFAULT_GEMINI_MODEL,
        systemInstruction: "",
        input: "",
      }),
    ).rejects.toMatchObject({
      code: "invalid_output",
      message: expect.stringMatching(/oversized/i),
    });
  });

  it("preserves upstreamStatus on 400/401/403 and parses Retry-After on 429 without leaking API key", async () => {
    const secret = "AIzaSy-secret-never-echo-99";
    for (const status of [400, 401, 403] as const) {
      const client = createGeminiFetchClient({
        apiKey: secret,
        fetchImpl: async () => new Response(`Rejected key ${secret}`, { status }),
      });
      const err = await client
        .generateJson({ model: DEFAULT_GEMINI_MODEL, systemInstruction: "", input: "" })
        .catch((caught: unknown) => caught);
      expect(err).toMatchObject({ code: "upstream_unavailable", upstreamStatus: status });
      expect((err as Error).message).not.toContain(secret);
    }

    const rateClient = createGeminiFetchClient({
      apiKey: secret,
      fetchImpl: async () =>
        new Response(`Quota exceeded ${secret}`, {
          status: 429,
          headers: { "Retry-After": "17" },
        }),
    });
    const rateErr = await rateClient
      .generateJson({ model: DEFAULT_GEMINI_MODEL, systemInstruction: "", input: "" })
      .catch((caught: unknown) => caught);
    expect(rateErr).toMatchObject({ code: "rate_limited", retryAfterSeconds: 17 });
    expect((rateErr as Error).message).not.toContain(secret);
  });
});
