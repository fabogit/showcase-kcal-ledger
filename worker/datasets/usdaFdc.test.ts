import { describe, expect, it } from "vite-plus/test";
import { createUsdaFdcAdapter } from "./usdaFdc.ts";

function readRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

describe("worker/datasets/usdaFdc", () => {
  it("posts JSON to hardcoded USDA endpoint using X-Api-Key header (never query param)", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    const adapter = createUsdaFdcAdapter({
      apiKey: "secret-usda-test-key",
      fetchImpl: async (input, init) => {
        capturedUrl = readRequestUrl(input);
        capturedInit = init;
        return new Response(
          JSON.stringify({
            foods: [
              {
                fdcId: 173944,
                description: "Bananas, raw",
                foodNutrients: [
                  { nutrientId: 1008, unitName: "KCAL", value: 89 },
                  { nutrientId: 1003, unitName: "G", value: 1.09 },
                  { nutrientId: 1005, unitName: "G", value: 22.8 },
                  { nutrientId: 1004, unitName: "G", value: 0.33 },
                ],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });

    const results = await adapter.search("banana", 5);
    expect(capturedUrl).toBe("https://api.nal.usda.gov/fdc/v1/foods/search");
    expect(capturedUrl).not.toContain("api_key");
    expect(capturedUrl).not.toContain("secret-usda-test-key");
    expect(capturedInit?.method).toBe("POST");
    expect(capturedInit?.redirect).toBe("error");
    expect(new Headers(capturedInit?.headers).get("X-Api-Key")).toBe("secret-usda-test-key");
    expect(
      JSON.parse(typeof capturedInit?.body === "string" ? capturedInit.body : "{}"),
    ).toMatchObject({
      query: "banana",
      pageSize: 5,
    });
    expect(results).toHaveLength(1);
    expect(results[0]?.externalId).toBe("173944");
  });

  it("fails closed with provider_not_configured when API key is missing and never leaks key in errors", async () => {
    const missing = createUsdaFdcAdapter({ apiKey: "   " });
    await expect(missing.search("apple", 5)).rejects.toMatchObject({
      code: "provider_not_configured",
    });

    const secret = "usda-super-secret-value";
    const failing = createUsdaFdcAdapter({
      apiKey: secret,
      fetchImpl: async () => new Response("Server error", { status: 503 }),
    });
    await expect(failing.search("apple", 5)).rejects.toSatisfy((err: unknown) => {
      return err instanceof Error && !err.message.includes(secret);
    });
  });
});
