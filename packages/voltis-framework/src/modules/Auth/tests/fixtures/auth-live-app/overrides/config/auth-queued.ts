// Composed over `queue-live-app` as `config/auth.ts`.
import type { AuthConfigShape } from "#voltis/modules/Auth/Config/AuthConfig";
import { Duration } from "#voltis/modules/DateTime/Duration";

/**
 * Each auth email is queued on the database connection and sent by a
 * worker, and open streams are rechecked every second.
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
    mail: { queued: true, connection: "database" },
    streams: { recheckInterval: Duration.ofSeconds(1) },
};
