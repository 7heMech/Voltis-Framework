// Composed over `queue-live-app` as `config/auth.ts`.
import type { AuthConfigShape } from "@voltis/modules/Auth/Config/AuthConfig";
import { Duration } from "@voltis/modules/DateTime/Duration";

/**
 * The live fixture's auth, with the hourly prune of expired links and
 * codes scheduled on the database queue connection. The fixture's
 * default queue connection is `sync`, where no worker could run a
 * schedule, so the prune names the database one.
 */
export const authConfig: AuthConfigShape = {
    pages: {
        signIn: "/sign-in",
        home: "/",
        verifyEmail: "/verify-email",
        resetPassword: "/reset-password",
        setPassword: "/set-password",
        magicLink: "/sign-in/link",
    },
    mail: { queued: false },
    streams: { recheckInterval: Duration.ofSeconds(1) },
    prune: { queueConnection: "database" },
};
