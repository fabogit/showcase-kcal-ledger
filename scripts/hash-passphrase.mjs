import { randomBytes, webcrypto } from "node:crypto";
import { createInterface } from "node:readline/promises";

// Cloudflare Workers Web Crypto limits PBKDF2 to 100,000 iterations.
const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const KEY_BYTES = 32;
const MIN_PASSPHRASE_LENGTH = 16;

function toBase64(bytes) {
  return Buffer.from(bytes).toString("base64");
}

async function hashPassphrase(passphrase) {
  const salt = randomBytes(SALT_BYTES);
  const encoder = new TextEncoder();
  const baseKey = await webcrypto.subtle.importKey(
    "raw",
    encoder.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derivedBits = await webcrypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    baseKey,
    KEY_BYTES * 8,
  );
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${toBase64(salt)}$${toBase64(new Uint8Array(derivedBits))}`;
}

async function readPipedStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks)
    .toString("utf8")
    .replace(/\r?\n$/, "");
}

async function readPassphrase() {
  if (typeof process.argv[2] === "string") {
    return process.argv[2];
  }
  if (!process.stdin.isTTY) {
    return readPipedStdin();
  }
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await rl.question(
      `Enter Owner Passphrase (minimum ${MIN_PASSPHRASE_LENGTH} characters): `,
    );
  } finally {
    rl.close();
  }
}

async function main() {
  const passphrase = await readPassphrase();

  if (
    !passphrase ||
    passphrase.length < MIN_PASSPHRASE_LENGTH ||
    passphrase.trim().length < MIN_PASSPHRASE_LENGTH
  ) {
    console.error(
      `Error: Owner Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} non-whitespace characters.`,
    );
    process.exitCode = 1;
    return;
  }

  const hash = await hashPassphrase(passphrase);
  const sessionSecret = randomBytes(32).toString("hex");

  process.stdout.write(`OWNER_PASSPHRASE_HASH=${hash}\n`);
  process.stdout.write(`SESSION_SECRET=${sessionSecret}\n`);
  console.error(
    "\nRotate both secrets together in Cloudflare Workers so all active sessions are invalidated:\n" +
      "  ./node_modules/.bin/wrangler secret put OWNER_PASSPHRASE_HASH\n" +
      "  ./node_modules/.bin/wrangler secret put SESSION_SECRET",
  );
}

await main();
