import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Db } from "mongodb";
import {
  parseEventTokenKeyring,
  type EventTokenKeyring,
} from "@/server/config/event-token-keyring";
import { getServerEnv } from "@/server/config/env";
import { getEventTokenKeyVersionStatus } from "@/server/security/event-token-key-registry";

export type EventTokenPurpose = "invitation" | "gallery";

export type EventTokenMetadata = {
  eventId: string;
  purpose: EventTokenPurpose;
  keyVersion: string;
  tokenVersion: number;
  hash: string;
  status?: "CURRENT" | "PREVIOUS";
  validUntil?: Date | null;
};

export type GeneratedEventToken = {
  token: string;
  metadata: EventTokenMetadata;
};

const EVENT_ID_PATTERN = /^[a-f\d]{24}$/i;
const KEY_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const HASH_PATTERN = /^[a-f\d]{64}$/i;

export function getConfiguredEventTokenKeyring(): EventTokenKeyring {
  const environment = getServerEnv();
  return parseEventTokenKeyring(
    environment.EVENT_TOKEN_KEYRING,
    environment.EVENT_TOKEN_ACTIVE_KEY_VERSION,
  );
}

function assertDerivationInputs(
  eventId: string,
  purpose: EventTokenPurpose,
  keyVersion: string,
  tokenVersion: number,
): void {
  if (!EVENT_ID_PATTERN.test(eventId))
    throw new Error("Invalid event identifier for token derivation.");
  if (purpose !== "invitation" && purpose !== "gallery")
    throw new Error("Invalid event token purpose.");
  if (!KEY_VERSION_PATTERN.test(keyVersion)) throw new Error("Invalid event token key version.");
  if (!Number.isSafeInteger(tokenVersion) || tokenVersion < 1) {
    throw new Error("Invalid event token version.");
  }
}

function isWellFormedToken(token: string): boolean {
  if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) return false;
  const decoded = Buffer.from(token, "base64url");
  return decoded.byteLength === 32 && decoded.toString("base64url") === token;
}

function extractKeyVersion(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object") return null;
  const candidate = (metadata as { keyVersion?: unknown }).keyVersion;
  return typeof candidate === "string" && KEY_VERSION_PATTERN.test(candidate) ? candidate : null;
}

function constantTimeStringEqual(left: string, right: string, encoding: BufferEncoding): boolean {
  const leftBytes = Buffer.from(left, encoding);
  const rightBytes = Buffer.from(right, encoding);
  return leftBytes.byteLength === rightBytes.byteLength && timingSafeEqual(leftBytes, rightBytes);
}

function deriveToken(
  keyring: EventTokenKeyring,
  eventId: string,
  purpose: EventTokenPurpose,
  keyVersion: string,
  tokenVersion: number,
): string {
  assertDerivationInputs(eventId, purpose, keyVersion, tokenVersion);
  const key = keyring.keys[keyVersion];
  if (!key || key.byteLength !== 32) throw new Error("Event token key version is unavailable.");

  // The fixed protocol label and purpose field provide domain separation.
  const message = [
    "birthday-party-event-token",
    "v1",
    purpose,
    eventId.toLowerCase(),
    keyVersion,
    tokenVersion,
  ].join("\0");
  return createHmac("sha256", key).update(message, "utf8").digest("base64url");
}

export async function generateEventToken(
  database: Db,
  keyring: EventTokenKeyring,
  input: { eventId: string; purpose: EventTokenPurpose; tokenVersion: number },
): Promise<GeneratedEventToken> {
  const keyVersion = keyring.activeKeyVersion;
  const status = await getEventTokenKeyVersionStatus(database, keyVersion);
  if (status !== "ACTIVE") throw new Error("Active event token key version is not registered.");

  const token = deriveToken(keyring, input.eventId, input.purpose, keyVersion, input.tokenVersion);
  return {
    token,
    metadata: {
      eventId: input.eventId.toLowerCase(),
      purpose: input.purpose,
      keyVersion,
      tokenVersion: input.tokenVersion,
      hash: createHash("sha256").update(token, "utf8").digest("hex"),
      status: "CURRENT",
      validUntil: null,
    },
  };
}

/**
 * Verifies a derived token only after a primary/majority registry read. Any
 * registry error, missing version, revoked version, or malformed metadata
 * fails closed. Registry status is intentionally never cached.
 */
export async function verifyEventToken(
  database: Db,
  keyring: EventTokenKeyring,
  token: string,
  metadata: EventTokenMetadata,
  now = new Date(),
): Promise<boolean> {
  if (!metadata || typeof metadata !== "object") return false;
  if (metadata.purpose !== "invitation" && metadata.purpose !== "gallery") return false;
  const keyVersion = extractKeyVersion(metadata);
  if (!keyVersion) return false;

  let status;
  try {
    status = await getEventTokenKeyVersionStatus(database, keyVersion);
  } catch {
    return false;
  }
  if (status !== "ACTIVE") return false;

  if (
    !isWellFormedToken(token) ||
    typeof metadata.hash !== "string" ||
    !HASH_PATTERN.test(metadata.hash)
  ) {
    return false;
  }
  if (metadata.purpose === "invitation") {
    if (metadata.status !== "CURRENT" && metadata.status !== "PREVIOUS") return false;
    if (metadata.status === "CURRENT" && metadata.validUntil != null) return false;
    if (metadata.status === "PREVIOUS" && !(metadata.validUntil instanceof Date)) return false;
  }
  if (!Number.isFinite(now.getTime())) return false;
  if (metadata.validUntil != null) {
    if (
      !(metadata.validUntil instanceof Date) ||
      !Number.isFinite(metadata.validUntil.getTime()) ||
      now.getTime() >= metadata.validUntil.getTime()
    ) {
      return false;
    }
  }

  try {
    const expected = deriveToken(
      keyring,
      metadata.eventId,
      metadata.purpose,
      keyVersion,
      metadata.tokenVersion,
    );
    const expectedHash = createHash("sha256").update(expected, "utf8").digest("hex");
    const suppliedHash = createHash("sha256").update(token, "utf8").digest("hex");
    return (
      constantTimeStringEqual(expectedHash, metadata.hash, "hex") &&
      constantTimeStringEqual(expected, token, "base64url") &&
      constantTimeStringEqual(suppliedHash, metadata.hash, "hex")
    );
  } catch {
    return false;
  }
}

export function hashEventToken(token: string): string {
  if (!isWellFormedToken(token)) throw new Error("Invalid event token.");
  return createHash("sha256").update(token, "utf8").digest("hex");
}
