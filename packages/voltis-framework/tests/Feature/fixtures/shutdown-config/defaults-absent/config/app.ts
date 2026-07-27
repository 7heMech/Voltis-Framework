import type { ApplicationEnvironment } from "@voltis/modules/Config/Types/ApplicationEnvironment";

// A complete, bootable app with NO `app.shutdown` block at all.
//
// The block is optional: an app that never tunes graceful shutdown must
// still boot, with the framework defaults (DEFAULT_HTTP_DRAIN_TIMEOUT_MS /
// DEFAULT_SHUTDOWN_TIMEOUT_MS) applying silently. Adding a `shutdown` key
// here — even one holding the default values — would destroy that
// distinction, because the tests reading this fixture assert that
// `app.shutdown` resolves to nothing.
//
// Every value is a literal rather than an `env()` read: Bun caches a
// dynamically imported config file per absolute path, so the FIRST boot of
// this directory freezes any env-derived value for the whole test process.
// Literals keep the fixture honest no matter how many times it is booted.
export const appConfig = {
    name: "ShutdownDefaultsAbsentFixture",
    url: "http://127.0.0.1",
    environment: "test" as ApplicationEnvironment,
    hostname: "127.0.0.1",
    port: 0,
    key: "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=",
    previousKeys: "",
};
