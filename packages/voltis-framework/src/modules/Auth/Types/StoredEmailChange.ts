import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * A change of email address that has been written, for what follows
 * it: the sessions it ends, the notice to the address the account had,
 * and the event.
 */
export type StoredEmailChange = {
    /** The id as the table holds it. */
    readonly userId: SessionUserId;

    /** The address the account had before this change. */
    readonly previousEmail: string;

    /** Whether that address had been verified. An address nobody proved is sent no notice. */
    readonly previousEmailWasVerified: boolean;

    /** The address this change gave the account. */
    readonly newEmail: string;

    /** The user's sessions-invalidated stamp as the statement that wrote the address left it. */
    readonly sessionsInvalidatedStamp: string;

    /** Whether that statement replaced the stamp, which ends the sessions established under the old one. */
    readonly endedSessions: boolean;
};
