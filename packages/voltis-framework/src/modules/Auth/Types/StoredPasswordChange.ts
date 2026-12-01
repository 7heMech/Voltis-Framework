import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/** What storing a new password for a user changed, for what must follow once the write stands. */
export type StoredPasswordChange = {
    /** The user's id as the table holds it. */
    readonly userId: SessionUserId;

    /** The user's sessions-invalidated count as the write left it. */
    readonly sessionsInvalidatedCount: number;

    /** Whether the write raised the count, which ends the sessions made under the old one. */
    readonly endedSessions: boolean;

    /** Whether the write marked the user's address verified. */
    readonly verifiedEmail: boolean;
};
