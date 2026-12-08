// Composed over `live-app` as `config/app.ts`.
/**
 * The production variant: identical to the base app config except for
 * the environment, which arms the production-only visibility rules —
 * the startup box's `(unencrypted)` suffix on a plaintext database
 * link is the one the channel tests assert.
 */
export const appConfig = {
    name: "LiveApp",
    environment: "production",
    url: "http://127.0.0.1",
    hostname: "127.0.0.1",
    port: 0,
    key: "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=",
    previousKeys: "",
};
