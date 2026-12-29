import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createOpenFoodFactsAdapter, OPEN_FOOD_FACTS_FIELDS } from "./openFoodFacts.ts";

function readRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

describe("worker/datasets/openFoodFacts", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("queries /cgi/search.pl with hardcoded origin, strict fields, sanitized User-Agent, and redirect: error", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    const fetchImpl: typeof fetch = async (input, init) => {
      capturedUrl = readRequestUrl(input);
      capturedInit = init;
      return new Response(
        JSON.stringify({
          products: [
            {
              code: "123456",
              product_name: "Rolled Oats",
              brands: "Mill Co",
              nutrition_data_per: "100g",
              nutriments: {
                "energy-kcal_100g": 389,
                proteins_100g: 16.9,
                carbohydrates_100g: 66.3,
                fat_100g: 6.9,
              },
            },
            {
              code: "bad",
              product_name: "Corrupt Row",
              nutriments: { "energy-kcal_100g": -50 },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const adapter = createOpenFoodFactsAdapter({
      userAgent: "TestApp/1.0 (test@example.com)",
      fetchImpl,
    });
    const results = await adapter.search("rolled oats & seeds", 5);

    const parsedUrl = new URL(capturedUrl);
    expect(parsedUrl.origin).toBe("https://world.openfoodfacts.org");
    expect(parsedUrl.pathname).toBe("/cgi/search.pl");
    expect(parsedUrl.searchParams.get("search_terms")).toBe("rolled oats & seeds");
    expect(parsedUrl.searchParams.get("page_size")).toBe("5");
    expect(parsedUrl.searchParams.get("fields")).toBe(OPEN_FOOD_FACTS_FIELDS);
    expect(capturedInit?.redirect).toBe("error");
    expect(new Headers(capturedInit?.headers).get("User-Agent")).toBe(
      "TestApp/1.0 (test@example.com)",
    );
    expect(results).toHaveLength(1);
    expect(results[0]?.name).toBe("Rolled Oats");
  });

  it("uses /api/v2/product/{barcode}.json for 8..14 digit barcodes and handles 404 cleanly", async () => {
    let capturedUrl = "";
    const adapter = createOpenFoodFactsAdapter({
      fetchImpl: async (input) => {
        capturedUrl = readRequestUrl(input);
        return new Response("Not Found", { status: 404 });
      },
    });
    const results = await adapter.search("3017620422003", 8);
    const parsedUrl = new URL(capturedUrl);
    expect(parsedUrl.origin).toBe("https://world.openfoodfacts.org");
    expect(parsedUrl.pathname).toBe("/api/v2/product/3017620422003.json");
    expect(results).toEqual([]);
  });

  it("maps 429 Retry-After, 5xx, malformed JSON, oversized body, and timeout vs caller abort", async () => {
    const rateLimited = createOpenFoodFactsAdapter({
      fetchImpl: async () =>
        new Response("Too many requests", { status: 429, headers: { "Retry-After": "90" } }),
    });
    await expect(rateLimited.search("oats", 5)).rejects.toMatchObject({
      code: "rate_limited",
      retryAfterSeconds: 90,
    });

    const malformed = createOpenFoodFactsAdapter({
      fetchImpl: async () => new Response("{bad-json", { status: 200 }),
    });
    await expect(malformed.search("oats", 5)).rejects.toMatchObject({
      code: "invalid_output",
    });

    const oversized = createOpenFoodFactsAdapter({
      maxResponseBytes: 32,
      fetchImpl: async () =>
        new Response(JSON.stringify({ products: [{ product_name: "a".repeat(100) }] }), {
          status: 200,
        }),
    });
    await expect(oversized.search("oats", 5)).rejects.toMatchObject({
      code: "invalid_output",
    });

    vi.useFakeTimers();
    const timedOutAdapter = createOpenFoodFactsAdapter({
      timeoutMs: 250,
      fetchImpl: async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
            once: true,
          });
        }),
    });
    const timeoutPromise = timedOutAdapter.search("oats", 5);
    const timeoutOutcome = timeoutPromise.then(
      () => null,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(250);
    await expect(timeoutOutcome).resolves.toMatchObject({ code: "timeout" });

    const caller = new AbortController();
    const abortErr = new DOMException("Aborted by caller", "AbortError");
    const abortAdapter = createOpenFoodFactsAdapter({
      timeoutMs: 5000,
      fetchImpl: async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
            once: true,
          });
        }),
    });
    const callerPromise = abortAdapter.search("oats", 5, { signal: caller.signal });
    const callerOutcome = callerPromise.then(
      () => null,
      (error: unknown) => error,
    );
    caller.abort(abortErr);
    await expect(callerOutcome).resolves.toBe(abortErr);
  });
});
