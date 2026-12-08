/**
 * Minimal app config for the queue's live fixture. Hardcoded literals
 * throughout: live scenarios vary behaviour by composing override files,
 * never by ambient env vars. Port 0 lets the OS pick a free port for every
 * boot. `timezone` is UTC so a schedule entry that names no zone reads the
 * same on every machine. The fixed test key keeps Encryption's boot happy
 * and is harmless outside production use.
 */
export const appConfig = {
    name: "QueueLiveApp",
    environment: "development",
    url: "http://127.0.0.1",
    hostname: "127.0.0.1",
    port: 0,
    timezone: "UTC",
    key: "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=",
    previousKeys: "",
};
