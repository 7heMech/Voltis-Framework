// Composed over `minimal-app` as `config/app.ts`.
//
// Tunes both shutdown timings explicitly:
//
//   httpDrainTimeoutMs: 0 — the documented "no grace window" mode: refuse new
//                           work and abort in-flight requests at once. Zero is
//                           valid for this key, unlike the ceiling.
//   timeoutMs: 2_000      — small enough that a test could drive a real
//                           shutdown against it.
export const appConfig = {
    name: "ShutdownConfigFixtureApp",
    url: "http://127.0.0.1",
    hostname: "127.0.0.1",
    port: 0,
    key: "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=",
    previousKeys: "",
    shutdown: {
        httpDrainTimeoutMs: 0,
        timeoutMs: 2_000,
    },
};
