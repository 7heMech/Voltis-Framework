import { defineEnvSchema } from "#voltis/modules/Config/Env/EnvSchema";

// Declares a required field with no default so the bootstrapper must fail when
// the var is not set. Tests set BOOTSTRAPPER_FIXTURE_REQUIRED to an invalid value
// or leave it unset to trigger the validation error.
export const envSchema = defineEnvSchema({
    BOOTSTRAPPER_FIXTURE_REQUIRED: { type: "number" },
});
