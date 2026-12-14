import { validateEventTokenKeyringConfiguration } from "@/server/config/event-token-keyring";

/** Validate server-only token keys before serving requests or scheduled handlers. */
export async function register() {
  validateEventTokenKeyringConfiguration(
    process.env.EVENT_TOKEN_KEYRING ?? "",
    process.env.EVENT_TOKEN_ACTIVE_KEY_VERSION ?? "",
  );
}
