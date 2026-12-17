// Composed over `detached-server-app` as `env.schema.ts`.
import { defineEnvSchema } from "#voltis/modules/Config/Env/EnvSchema";

/**
 * The detached-server app's variables, and two a `voltis dev` case sets
 * from `.env` and from the shell, which the probe's `/env-markers` route
 * reads back. APP_PORT defaults to 0, so the OS gives each server a free
 * port of its own.
 */
export const envSchema = defineEnvSchema({
    APP_HOSTNAME: { type: "string", default: "127.0.0.1" },
    APP_PORT: { type: "number", default: 0 },
    DEV_PROBE_FILE_MARKER: { type: "string", default: "unset" },
    DEV_PROBE_SHELL_MARKER: { type: "string", default: "unset" },
});
