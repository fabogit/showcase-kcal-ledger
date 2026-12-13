import { base64ToBytes, bytesToBase64, importHmacSha256Key } from "./encoding.ts";

// Cloudflare Workers Web Crypto limits PBKDF2 to 100,000 iterations.
export const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const KEY_BYTES = 32;
const HASH_PREFIX = "pbkdf2_sha256";
const IP_HMAC_DOMAIN_PREFIX = "kcal-ledger:rate-limit:ip:v1:";
const STRICT_DIGITS_RE = /^\d+$/;

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  const subtleWithTimingSafe = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (left: ArrayBufferView, right: ArrayBufferView) => boolean;
  };
  if (typeof subtleWithTimingSafe.timingSafeEqual === "function") {
    return subtleWithTimingSafe.timingSafeEqual(a, b);
  }
  // Fallback for Node/jsdom test runtimes where SubtleCrypto.timingSafeEqual is absent.
  let diff = 0;
  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function derivePbkdf2Bits(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
  keyBytes: number,
): Promise<Uint8Array> {
  const baseKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: salt as BufferSource,
      iterations,
      hash: "SHA-256",
    },
    baseKey,
    keyBytes * 8,
  );
  return new Uint8Array(derivedBits);
}

/**
 * Hashes an Owner Passphrase with PBKDF2-SHA256 at 100,000 iterations and a 16-byte random salt.
 */
export async function hashPassphrase(passphrase: string): Promise<string> {
  const salt = new Uint8Array(SALT_BYTES);
  crypto.getRandomValues(salt);
  const derived = await derivePbkdf2Bits(passphrase, salt, PBKDF2_ITERATIONS, KEY_BYTES);
  return `${HASH_PREFIX}$${PBKDF2_ITERATIONS}$${bytesToBase64(salt)}$${bytesToBase64(derived)}`;
}

/**
 * Verifies a plaintext Passphrase against a stored PBKDF2-SHA256 hash in constant time.
 */
export async function verifyPassphrase(passphrase: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 4) {
    return false;
  }
  const [scheme, iterRaw, saltB64, expectedB64] = parts;
  if (scheme !== HASH_PREFIX || !STRICT_DIGITS_RE.test(iterRaw)) {
    return false;
  }
  const iterations = Number.parseInt(iterRaw, 10);
  if (!Number.isInteger(iterations) || iterations <= 0 || iterations > PBKDF2_ITERATIONS) {
    return false;
  }
  const salt = base64ToBytes(saltB64);
  const expected = base64ToBytes(expectedB64);
  if (!salt || !expected || salt.byteLength !== SALT_BYTES || expected.byteLength !== KEY_BYTES) {
    return false;
  }

  const derived = await derivePbkdf2Bits(passphrase, salt, iterations, expected.byteLength);
  return constantTimeEqual(derived, expected);
}

/**
 * Computes a domain-separated HMAC-SHA256 hex digest for rate-limit IP keys.
 */
export async function hmacClientIp(ip: string, secret: string): Promise<string> {
  const key = await importHmacSha256Key(secret, ["sign"]);
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${IP_HMAC_DOMAIN_PREFIX}${ip}`),
  );
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}
