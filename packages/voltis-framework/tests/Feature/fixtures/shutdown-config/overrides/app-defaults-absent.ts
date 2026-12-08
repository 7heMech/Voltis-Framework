// Composed over `minimal-app` as `config/app.ts`.
/**
 * Carries NO `app.shutdown` block at all. The block is optional: an app that
 * never tunes graceful shutdown must still boot, with the framework defaults
 * applying silently. Adding a `shutdown` key here — even one holding the
 * default values — would destroy the distinction the test asserts, because it
 * reads `app.shutdown` back and expects nothing.
 */
export const appConfig = {
    name: "ShutdownConfigFixtureApp",
    url: "http://127.0.0.1",
    hostname: "127.0.0.1",
    port: 0,
    key: "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=",
    previousKeys: "",
};
