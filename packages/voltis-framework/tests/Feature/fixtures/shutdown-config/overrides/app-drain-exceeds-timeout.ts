// Composed over `minimal-app` as `config/app.ts`.
/**
 * A drain window larger than the overall ceiling that bounds it. The pairing
 * is coherent (both values are well-formed) but suspicious: the watchdog would
 * cut the drain short. Boot must therefore SUCCEED and warn — deliberately not
 * a fail-loud case.
 */
export const appConfig = {
    name: "ShutdownConfigFixtureApp",
    url: "http://127.0.0.1",
    hostname: "127.0.0.1",
    port: 0,
    key: "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=",
    previousKeys: "",
    shutdown: {
        httpDrainTimeoutMs: 5_000,
        timeoutMs: 3_000,
    },
};
