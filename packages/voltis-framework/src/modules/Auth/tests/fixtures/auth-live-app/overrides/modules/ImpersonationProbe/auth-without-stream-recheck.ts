// Composed over `queue-live-app` as `config/auth.ts`.
import type { AuthConfigShape } from "#voltis/modules/Auth/Config/AuthConfig";

/**
 * The auth live fixture's settings with no recheck of open streams, so a
 * stream a case sees end was ended in its own server process, by the
 * request that ended its session, and never by a turn of the recheck.
 * Each auth email is sent inside the call that asks for it.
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
    streams: { recheckInterval: null },
};
