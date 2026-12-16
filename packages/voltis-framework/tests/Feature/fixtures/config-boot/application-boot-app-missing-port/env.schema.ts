import { defineEnvSchema } from "#voltis/modules/Config/Env/EnvSchema";

// Mirrors the application-boot fixture's schema so env validation passes
// with defaults. The `app` namespace this fixture's tests probe comes
// from `config/app.ts`, not from these env vars — APP_PORT here populates
// the `env` namespace, never `app.port`.
export const envSchema = defineEnvSchema({
    APP_NAME: { type: "string", default: "AppMissingPortFixture" },
    APP_ENV: {
        type: "enum",
        values: ["development", "production", "test"] as const,
        default: "development",
    },
    APP_HOSTNAME: { type: "string", default: "127.0.0.1" },
    APP_PORT: { type: "number", default: 0 },
    APP_KEY: { type: "string", default: "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=" },
    APP_PREVIOUS_KEYS: { type: "string", default: "" },
});
