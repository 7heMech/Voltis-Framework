import type { ApplicationEnvironment } from "@voltis/modules/Config/Types/ApplicationEnvironment";

// A complete, bootable app whose HTTP drain window is LARGER than the
// overall shutdown ceiling that bounds it.
//
// The combination is coherent (both values are well-formed) but
// suspicious: the watchdog would cut the drain short. Boot must therefore
// SUCCEED and warn — this pair is deliberately not a fail-loud case, and
// the fixture exists to keep that distinction pinned.
//
// Literals rather than `env()` reads: Bun caches a dynamically imported
// config file per absolute path, so the first boot of this directory would
// freeze any env-derived value for the rest of the test process.
export const appConfig = {
    name: "ShutdownDrainExceedsTimeoutFixture",
    url: "http://127.0.0.1",
    environment: "test" as ApplicationEnvironment,
    hostname: "127.0.0.1",
    port: 0,
    key: "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=",
    previousKeys: "",
    shutdown: {
        httpDrainTimeoutMs: 5_000,
        timeoutMs: 3_000,
    },
};
