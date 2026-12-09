const KEY_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const BASE64URL_32_BYTE_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type EventTokenKeyring = {
  activeKeyVersion: string;
  keys: Readonly<Record<string, Buffer>>;
};

/**
 * Parses the server-only JSON keyring. Each value must be the canonical
 * base64url encoding of exactly 32 random bytes.
 */
export function parseEventTokenKeyring(
  serializedKeyring: string,
  activeKeyVersion: string,
): EventTokenKeyring {
  let parsed: unknown;
  try {
    parsed = JSON.parse(serializedKeyring);
  } catch {
    throw new Error("EVENT_TOKEN_KEYRING must be valid JSON.");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("EVENT_TOKEN_KEYRING must be a JSON object of versioned keys.");
  }

  const keys = Object.create(null) as Record<string, Buffer>;
  for (const [version, encodedKey] of Object.entries(parsed)) {
    if (!KEY_VERSION_PATTERN.test(version)) {
      throw new Error("EVENT_TOKEN_KEYRING contains an invalid key version.");
    }
    if (typeof encodedKey !== "string" || !BASE64URL_32_BYTE_KEY_PATTERN.test(encodedKey)) {
      throw new Error("EVENT_TOKEN_KEYRING keys must be 32-byte base64url values.");
    }

    const key = Buffer.from(encodedKey, "base64url");
    if (key.byteLength !== 32 || key.toString("base64url") !== encodedKey) {
      throw new Error("EVENT_TOKEN_KEYRING keys must be canonical 32-byte base64url values.");
    }
    keys[version] = key;
  }

  if (!KEY_VERSION_PATTERN.test(activeKeyVersion) || !Object.hasOwn(keys, activeKeyVersion)) {
    throw new Error("EVENT_TOKEN_ACTIVE_KEY_VERSION must identify a configured key.");
  }

  return { activeKeyVersion, keys };
}

export function validateEventTokenKeyringConfiguration(
  serializedKeyring: string,
  activeKeyVersion: string,
): void {
  parseEventTokenKeyring(serializedKeyring, activeKeyVersion);
}
