import { defineEnvSchema } from "@voltis/modules/Config/Env/EnvSchema";

// PROBE_LOG_OUTPUT decides where the app's log records go: `none` (the
// default) for a case's in-process boot, which must stay out of the test
// runner's output, and `console` for a spawned worker, whose JSON lines a
// case reads. `QueueLiveApp.startWorker()` sets it; the spawn is hermetic,
// so nothing else in the runner's environment reaches the child.
export const envSchema = defineEnvSchema({
    PROBE_LOG_OUTPUT: { type: "string", default: "none" },
});
