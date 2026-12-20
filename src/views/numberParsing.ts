const STRICT_INTEGER_PATTERN = /^-?\d+$/;
const STRICT_NUMBER_PATTERN = /^-?(?:\d+\.?\d*|\.\d+)$/;

/**
 * Parses a required integer input strictly without coercing empty strings to 0.
 */
export function parseStrictInteger(raw: string, label: string): { value?: number; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { error: `${label} is required.` };
  }
  if (!STRICT_INTEGER_PATTERN.test(trimmed)) {
    return { error: `Enter a whole number for ${label.toLowerCase()}.` };
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) {
    return { error: `Enter a valid whole number for ${label.toLowerCase()}.` };
  }
  return { value };
}

/**
 * Parses a required decimal input strictly using dot notation without coercing empty strings to 0.
 */
export function parseStrictNumber(
  raw: string,
  label: string,
  example = "150.5",
): { value?: number; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { error: `${label} is required.` };
  }
  if (!STRICT_NUMBER_PATTERN.test(trimmed)) {
    return {
      error: `Enter a valid number using a dot for decimals, e.g. ${example}.`,
    };
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return {
      error: `Enter a valid number using a dot for decimals, e.g. ${example}.`,
    };
  }
  return { value };
}
