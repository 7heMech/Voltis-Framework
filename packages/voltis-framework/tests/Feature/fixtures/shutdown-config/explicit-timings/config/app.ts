import type { ApplicationEnvironment } from "@voltis/modules/Config/Types/ApplicationEnvironment";

// A complete, bootable app that tunes both shutdown timings explicitly.
//
//   httpDrainTimeoutMs: 0 — the documented "no grace window" mode: refuse
//                           new work and abort in-flight requests at once.
//                           Zero is valid for this key, unlike the ceiling.
//   timeoutMs:      2_000 — a small but workable overall ceiling; the
//                           teardown of a test reading this fixture runs a
//                           real shutdown against it.
//
// Literals rather than `env()` reads: Bun caches a dynamically imported
// config file per absolute path, so the first boot of this directory would
// freeze any env-derived value for the rest of the test process.
export const appConfig = {
    name: "ShutdownExplicitTimingsFixture",
    url: "http://127.0.0.1",
    environment: "test" as ApplicationEnvironment,
    hostname: "127.0.0.1",
    port: 0,
    key: "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=",
    previousKeys: "",
    shutdown: {
        httpDrainTimeoutMs: 0,
        timeoutMs: 2_000,
    },
};
