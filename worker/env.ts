export interface AppBindings extends Env {
  OWNER_PASSPHRASE_HASH?: string;
  SESSION_SECRET?: string;
}

export interface ConfiguredAuthSecrets {
  passphraseHash: string;
  sessionSecret: string;
}

/**
 * Returns non-empty configured auth secrets or null so callers fail closed.
 */
export function getConfiguredAuthSecrets(env: AppBindings): ConfiguredAuthSecrets | null {
  const passphraseHash = env.OWNER_PASSPHRASE_HASH?.trim() ?? "";
  const sessionSecret = env.SESSION_SECRET?.trim() ?? "";
  if (!passphraseHash || !sessionSecret) {
    return null;
  }
  return { passphraseHash, sessionSecret };
}
