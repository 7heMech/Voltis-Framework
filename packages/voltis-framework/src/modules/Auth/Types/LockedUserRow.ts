import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * A user's row, read under a row lock that lasts until the transaction
 * around the read ends. Only `UsersTable.lockRow()` hands one out, so a
 * method that takes one can only be called while that lock is held:
 * every change to a user's links and codes is made under it, which is
 * what makes two requests for one user take turns.
 */
export type LockedUserRow = {
    /** The id as the table holds it. */
    readonly id: SessionUserId;

    readonly emailAddress: string;

    /** When the address was verified, or `null` while it is not. */
    readonly emailVerifiedAt: Instant | null;

    /** Whether the account has a password. The hash itself is never read here. */
    readonly hasPassword: boolean;

    readonly sessionsInvalidatedStamp: string;
};
