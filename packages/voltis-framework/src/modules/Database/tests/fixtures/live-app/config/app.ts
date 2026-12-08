/**
 * Minimal app config for the live database wiring fixture. Hardcoded
 * literals throughout — live scenarios vary behaviour by composing
 * override files, never by ambient env vars. Port 0 lets the OS pick a
 * free port for every boot, so in-process serves and spawned serves
 * never collide. The fixed test key keeps Encryption's boot happy and
 * is harmless outside production use.
 */
export const appConfig = {
    name: "LiveApp",
    environment: "development",
    url: "http://127.0.0.1",
    hostname: "127.0.0.1",
    port: 0,
    key: "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=",
    previousKeys: "",
};
