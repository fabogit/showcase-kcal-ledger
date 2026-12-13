import { randomBytes, webcrypto } from "node:crypto";

// Cloudflare Workers Web Crypto limits PBKDF2 to 100,000 iterations.
const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const KEY_BYTES = 32;
const MIN_PASSPHRASE_LENGTH = 16;
const MAX_PASSPHRASE_LENGTH = 1024;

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

function readMaskedTtyPassphrase() {
  return new Promise((resolve, reject) => {
    process.stderr.write(
      `Enter Owner Passphrase (${MIN_PASSPHRASE_LENGTH}-${MAX_PASSPHRASE_LENGTH} characters, input hidden): `,
    );
    const stdin = process.stdin;
    const wasRaw = Boolean(stdin.isRaw);
    let buffer = "";

    const cleanup = () => {
      stdin.off("data", onData);
      if (typeof stdin.setRawMode === "function") {
        stdin.setRawMode(wasRaw);
      }
      stdin.pause();
    };

    const onData = (chunk) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      for (const ch of text) {
        if (ch === "\u0003") {
          cleanup();
          process.stderr.write("\n");
          reject(new Error("Passphrase entry cancelled."));
          return;
        }
        if (ch === "\r" || ch === "\n") {
          cleanup();
          process.stderr.write("\n");
          resolve(buffer);
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          buffer = buffer.slice(0, -1);
          continue;
        }
        if (ch >= " ") {
          buffer += ch;
        }
      }
    };

    if (typeof stdin.setRawMode === "function") {
      stdin.setRawMode(true);
    }
    stdin.resume();
    stdin.on("data", onData);
  });
}

async function readInput() {
  if (process.stdin.isTTY) {
    return readMaskedTtyPassphrase();
  }
  return readPipedStdin();
}

async function main() {
  if (process.argv.length > 2) {
    console.error(
      "Error: passphrases cannot be passed as positional arguments. Use the interactive masked prompt or pipe via stdin.",
    );
    process.exitCode = 1;
    return;
  }

  let rawInput;
  try {
    rawInput = await readInput();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Failed to read passphrase.");
    process.exitCode = 1;
    return;
  }

  if (
    !rawInput ||
    rawInput.length < MIN_PASSPHRASE_LENGTH ||
    rawInput.trim().length < MIN_PASSPHRASE_LENGTH
  ) {
    console.error(
      `Error: Owner Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} non-whitespace characters.`,
    );
    process.exitCode = 1;
    return;
  }

  if (rawInput.length > MAX_PASSPHRASE_LENGTH) {
    console.error(`Error: Owner Passphrase must be at most ${MAX_PASSPHRASE_LENGTH} characters.`);
    process.exitCode = 1;
    return;
  }

  const hash = await hashPassphrase(rawInput);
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
