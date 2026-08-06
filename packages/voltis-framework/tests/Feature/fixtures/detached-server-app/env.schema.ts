import { defineEnvSchema } from "@voltis/modules/Config/Env/EnvSchema";

// APP_PORT defaults to 0 so the OS assigns a free port to every composed
// instance — collision-free and parallel-safe. The detached child publishes
// the real bound address through its status file, which is how the
// `server:start` probe and `server:status` find it.
export const envSchema = defineEnvSchema({
    APP_HOSTNAME: { type: "string", default: "127.0.0.1" },
    APP_PORT: { type: "number", default: 0 },
});
