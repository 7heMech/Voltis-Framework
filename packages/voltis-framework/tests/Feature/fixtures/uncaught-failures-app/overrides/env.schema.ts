// Composed over `minimal-app` as `env.schema.ts` (the base carries none).
import { defineEnvSchema } from "@voltis/modules/Config/Env/EnvSchema";

/**
 * Every setting the uncaught-failure feature tests turn, declared so the
 * spawning test can set it in the child process's environment. `env()`
 * reads only the validated tree, so an undeclared variable would be
 * invisible to the config files.
 */
export const envSchema = defineEnvSchema({
    APP_HOSTNAME: { type: "string", default: "127.0.0.1" },
    /**
     * Port 0 lets the OS choose a free port, which the test learns from the
     * "HTTP server started on <host>:<port>" line or the status file.
     */
    APP_PORT: { type: "number", default: 0 },
    APP_UNHANDLED_REJECTIONS: { type: "string", default: "log" },
    /**
     * 'silent' drops every record, which is how a case proves a failure
     * reaches stderr when no transport writes it.
     */
    LOG_LEVEL: { type: "string", default: "info" },
    /**
     * The absolute path of the file the handed-later transport appends
     * to. Set, the app adds that transport beside its log file; unset, it
     * adds none.
     */
    CRASH_PROBE_HANDED_LATER_LOG: { type: "string", optional: true },
});
