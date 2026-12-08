import { describe, expect, it } from "vite-plus/test";
import worker from "./index.ts";

describe("worker boilerplate", () => {
  it("returns 200 ok on GET /api/health", async () => {
    const response = worker.fetch(new Request("http://localhost/api/health"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it("returns 404 on unknown API routes", async () => {
    const response = worker.fetch(new Request("http://localhost/api/unknown"));
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "Not found" });
  });
});
