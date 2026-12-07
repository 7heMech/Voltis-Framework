import type { VerificationCodeState } from "@voltis/modules/Auth/Enums/VerificationCodeState";
import type { Instant } from "@voltis/modules/DateTime/Instant";

/**
 * How a user's verification code stands, as
 * `EmailVerification.codeStatus()` answers it for the page where the
 * code is typed in.
 *
 * Every time is the database's own.
 */
export type VerificationCodeStatus = {
    /** How the code stands: usable, no longer usable, or never sent because its email failed. */
    readonly codeState: VerificationCodeState;

    /**
     * When the code was made. A verification code is made by whatever
     * sends its email, the request or a queue worker, just before the
     * send, so this is also when the send was tried, whether or not it
     * went: `codeState` says which.
     */
    readonly codeIssuedAt: Instant;

    /** When the code stops working, or `null` when its email could not be sent, so there is no code. */
    readonly codeExpiresAt: Instant | null;
};
