// Composed over `minimal-app` as `env.schema.ts` (the base carries none).
import { defineEnvSchema } from "@voltis/modules/Config/Env/EnvSchema";

export const envSchema = defineEnvSchema({
    APP_NAME: { type: "string", default: "AppBootRuntimeFixture" },
    APP_ENV: {
        type: "enum",
        values: ["development", "production", "test"] as const,
        default: "development",
    },
    APP_HOSTNAME: { type: "string", default: "127.0.0.1" },
    APP_PORT: { type: "number", default: 0 },
    APP_KEY: { type: "string", default: "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=" },
    APP_PREVIOUS_KEYS: { type: "string", default: "" },
    APP_CIPHER: {
        type: "enum",
        values: ["aes-256-gcm", "aes-128-gcm", "chacha20-poly1305", "aes-256-cbc"] as const,
        default: "aes-256-gcm",
    },
});
