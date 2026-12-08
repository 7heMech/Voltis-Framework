// Composed over `queue-live-app` as `config/app.ts`.
/**
 * The base app config in Asia/Kolkata, whose offset from UTC (+05:30) is
 * not a whole number of hours, so an hourly entry read in the app's own
 * zone would come due at half past each UTC hour: so a case can tell that
 * the framework's prune entry names its own zone, UTC, rather than
 * inheriting `app.timezone`.
 */
export const appConfig = {
    name: "QueueLiveApp",
    environment: "development",
    url: "http://127.0.0.1",
    hostname: "127.0.0.1",
    port: 0,
    timezone: "Asia/Kolkata",
    key: "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=",
    previousKeys: "",
};
