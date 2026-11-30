import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/** What a sign-in reads of a user, by address, to check a password and establish a session. */
export type UserCredentials = {
    readonly id: SessionUserId;

    /** The stored hash, or `null` for an account that has no password. */
    readonly passwordHash: string | null;

    /** How many times the user has been signed out everywhere, as the same read found it. */
    readonly sessionsInvalidatedCount: number;
};
