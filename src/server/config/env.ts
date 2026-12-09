import { z } from "zod";
import { validateEventTokenKeyringConfiguration } from "@/server/config/event-token-keyring";

const serverEnvSchema = z
  .object({
    AUTH_SECRET: z.string().min(1),
    AUTH_GOOGLE_ID: z.string().min(1),
    AUTH_GOOGLE_SECRET: z.string().min(1),
    MONGODB_URI: z.string().min(1),
    MONGODB_DB: z.string().min(1),
    APP_BASE_URL: z.string().url(),
    EVENT_TOKEN_KEYRING: z.string().min(1),
    EVENT_TOKEN_ACTIVE_KEY_VERSION: z.string().min(1),
  })
  .superRefine((environment, context) => {
    try {
      validateEventTokenKeyringConfiguration(
        environment.EVENT_TOKEN_KEYRING,
        environment.EVENT_TOKEN_ACTIVE_KEY_VERSION,
      );
    } catch {
      context.addIssue({
        code: "custom",
        path: ["EVENT_TOKEN_KEYRING"],
        message: "Event token keyring configuration is invalid.",
      });
    }
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export function parseServerEnv(input: Record<string, unknown>): ServerEnv {
  return serverEnvSchema.parse(input);
}

export function getServerEnv(): ServerEnv {
  return parseServerEnv(process.env);
}
