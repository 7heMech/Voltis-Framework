import { defineEnvSchema } from "#voltis/modules/Config/Env/EnvSchema";

// Intentionally misnamed — the loader expects the export to be called `envSchema`.
export const mySchema = defineEnvSchema({
    APP_NAME: { type: "string", default: "FixtureApp" },
});
