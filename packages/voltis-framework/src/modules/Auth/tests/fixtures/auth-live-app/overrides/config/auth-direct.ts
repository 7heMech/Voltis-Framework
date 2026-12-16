// Composed over `queue-live-app` as `config/auth.ts`.
import type { AuthConfigShape } from "#voltis/modules/Auth/Config/AuthConfig";
import { Duration } from "#voltis/modules/DateTime/Duration";

/**
 * Each auth email is sent inside the call that asks for it, and open
 * streams are rechecked every second, so a case can wait for a turn.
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
};
