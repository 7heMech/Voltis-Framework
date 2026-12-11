import type { PendingEmailChangeCodeState } from "#voltis/modules/Auth/Enums/PendingEmailChangeCodeState";
import type { Instant } from "#voltis/modules/DateTime/Instant";

/**
 * A change of email address a user asked for and has not confirmed, as
 * `context.auth.pendingEmailChange()` answers it for an account page.
 * Until it is confirmed, nothing about the account has changed.
 *
 * Every time is the database's own.
 */
export type PendingEmailChange = {
    /** The address the user asked to change to. */
    readonly email: string;

    /**
     * When the newest code for the change was asked for: by the request
     * for the change, or by the last request for a new code.
     */
    readonly codeAskedForAt: Instant;

    /** How that code stands: being sent, usable, no longer usable, or never sent because its email failed. */
    readonly codeState: PendingEmailChangeCodeState;

    /** When the code stops working, or `null` while there is no code: it is being sent, or its email could not be sent. */
    readonly codeExpiresAt: Instant | null;

    /**
     * When the change itself is dropped if it is not confirmed:
     * `auth.emailChange.pendingExpiry` after `codeAskedForAt`.
     */
    readonly expiresAt: Instant;
};
