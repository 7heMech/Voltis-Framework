import { defineEnvSchema } from "@voltis/modules/Config/Env/EnvSchema";

export const envSchema = defineEnvSchema({
    APP_NAME: { type: "string", default: "BootstrapFixture" },
    APP_PORT: { type: "number", default: 3000 },
    APP_DEBUG: { type: "boolean", default: false },
    APP_ENV: {
        type: "enum",
        values: ["development", "production", "test"] as const,
        default: "development",
    },
});
