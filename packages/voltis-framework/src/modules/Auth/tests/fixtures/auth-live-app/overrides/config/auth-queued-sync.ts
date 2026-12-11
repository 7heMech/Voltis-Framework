// Composed over `queue-live-app` as `config/auth.ts`.
import type { AuthConfigShape } from "#voltis/modules/Auth/Config/AuthConfig";
import { Duration } from "#voltis/modules/DateTime/Duration";

/**
 * Each auth email is queued on the `sync` connection, whose job runs
 * inside the call that queues it, or at the COMMIT of a transaction
 * around that call. Open streams are rechecked every second.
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
    mail: { queued: true, connection: "sync" },
    streams: { recheckInterval: Duration.ofSeconds(1) },
};
