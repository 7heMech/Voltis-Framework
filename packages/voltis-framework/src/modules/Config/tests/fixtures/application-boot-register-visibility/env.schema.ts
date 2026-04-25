import { defineEnvSchema } from "@voltis/modules/Config/Env/EnvSchema";

export const envSchema = defineEnvSchema({
    APP_NAME: { type: "string", default: "AppBootRegisterVisibilityFixture" },
    APP_ENV: {
        type: "enum",
        values: ["development", "production", "test"] as const,
        default: "development",
    },
    APP_HOSTNAME: { type: "string", default: "127.0.0.1" },
    APP_PORT: { type: "number", default: 0 },
});
