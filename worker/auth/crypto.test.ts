import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { hmacClientIp, hashPassphrase, PBKDF2_ITERATIONS, verifyPassphrase } from "./crypto.ts";

const VALID_PASSPHRASE = "correct-horse-battery-staple-99";
const SCRIPT_PATH = resolve(process.cwd(), "scripts/hash-passphrase.mjs");

describe("auth crypto seam", () => {
  it("hashes a passphrase with PBKDF2-SHA256 at 100,000 iterations and distinct random salts", async () => {
    const hashA = await hashPassphrase(VALID_PASSPHRASE);
    const hashB = await hashPassphrase(VALID_PASSPHRASE);

    expect(hashA).not.toBe(hashB);

    const parts = hashA.split("$");
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe("pbkdf2_sha256");
    expect(parts[1]).toBe(String(PBKDF2_ITERATIONS));
    expect(PBKDF2_ITERATIONS).toBe(100_000);
    expect(Buffer.from(parts[2], "base64").byteLength).toBe(16);
    expect(Buffer.from(parts[3], "base64").byteLength).toBe(32);
  });

  it("verifies a matching passphrase and rejects mismatches", async () => {
    const storedHash = await hashPassphrase(VALID_PASSPHRASE);

    await expect(verifyPassphrase(VALID_PASSPHRASE, storedHash)).resolves.toBe(true);
    await expect(verifyPassphrase("wrong-passphrase-with-16-chars", storedHash)).resolves.toBe(
      false,
    );
  });

  it("rejects malformed stored hash strings without throwing", async () => {
    const validHash = await hashPassphrase(VALID_PASSPHRASE);
    const [, , validSalt, validDigest] = validHash.split("$");

    const malformedHashes = [
      "",
      "not-a-hash",
      `argon2id$100000$${validSalt}$${validDigest}`,
      `pbkdf2_sha256$0$${validSalt}$${validDigest}`,
      `pbkdf2_sha256$-100$${validSalt}$${validDigest}`,
      `pbkdf2_sha256$100001$${validSalt}$${validDigest}`,
      `pbkdf2_sha256$100000x$${validSalt}$${validDigest}`,
      `pbkdf2_sha256$100000$***$${validDigest}`,
      `pbkdf2_sha256$100000$${validSalt}$***`,
      `pbkdf2_sha256$100000$${Buffer.from("short").toString("base64")}$${validDigest}`,
      `pbkdf2_sha256$100000$${validSalt}$${Buffer.from("short").toString("base64")}`,
      `${validHash}$extra`,
    ];

    for (const candidate of malformedHashes) {
      await expect(verifyPassphrase(VALID_PASSPHRASE, candidate)).resolves.toBe(false);
    }
  });

  it("computes deterministic domain-separated HMAC-SHA256 digests for client IPs", async () => {
    const secretA = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const secretB = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

    const digest1 = await hmacClientIp("203.0.113.42", secretA);
    const digest2 = await hmacClientIp("203.0.113.42", secretA);
    const digestOtherIp = await hmacClientIp("203.0.113.43", secretA);
    const digestOtherSecret = await hmacClientIp("203.0.113.42", secretB);

    expect(digest1).toMatch(/^[0-9a-f]{64}$/);
    expect(digest1).toBe(digest2);
    expect(digest1).not.toBe(digestOtherIp);
    expect(digest1).not.toBe(digestOtherSecret);
  });
});

describe("hash-passphrase CLI seam", () => {
  it("rejects positional CLI passphrase arguments to avoid shell-history exposure", () => {
    const result = spawnSync(process.execPath, [SCRIPT_PATH, VALID_PASSPHRASE], {
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).not.toContain(VALID_PASSPHRASE);
    expect(result.stderr).toMatch(/argument|stdin|prompt/i);
  });

  it("rejects passphrases shorter than 16 characters or longer than 1024 characters via stdin", () => {
    for (const invalidPassphrase of ["too-short-15chr", "   short-pad   ", "a".repeat(1025)]) {
      const result = spawnSync(process.execPath, [SCRIPT_PATH], {
        input: `${invalidPassphrase}\n`,
        encoding: "utf8",
      });
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toMatch(/16|1024/);
    }
  });

  it("outputs verifiable OWNER_PASSPHRASE_HASH, SESSION_SECRET, and rotation guidance without echoing passphrase", async () => {
    const result = spawnSync(process.execPath, [SCRIPT_PATH], {
      input: `${VALID_PASSPHRASE}\n`,
      encoding: "utf8",
    });

    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain(VALID_PASSPHRASE);
    expect(result.stderr).not.toContain(VALID_PASSPHRASE);
    expect(result.stderr).toContain("OWNER_PASSPHRASE_HASH");
    expect(result.stderr).toContain("SESSION_SECRET");

    const hashMatch = /^OWNER_PASSPHRASE_HASH=(.+)$/m.exec(result.stdout);
    const secretMatch = /^SESSION_SECRET=([0-9a-f]{64})$/m.exec(result.stdout);
    expect(hashMatch?.[1]).toBeTruthy();
    expect(secretMatch?.[1]).toBeTruthy();

    await expect(verifyPassphrase(VALID_PASSPHRASE, hashMatch![1])).resolves.toBe(true);
  });
});
