import { defineEnvSchema } from "#voltis/modules/Config/Env/EnvSchema";

export const envSchema = defineEnvSchema({
    APP_NAME: { type: "string", default: "FixtureApp" },
    APP_PORT: { type: "number", default: 3000 },
});
