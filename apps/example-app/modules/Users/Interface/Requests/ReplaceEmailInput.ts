/**
 * What the admin's "replace this user's email address" form sends: the
 * fields ReplaceEmailRequest validates, as they travel in JSON.
 * The browser's code imports this file, so it imports nothing the
 * server runs on.
 */
export type ReplaceEmailInput = {
    readonly userId: number;
    readonly email: string;

    /** Marks the new address verified. Unticked, it is unverified. */
    readonly emailVerified: boolean;

    /** Signs the user out everywhere. Unticked, their sessions stay. */
    readonly invalidateSessions: boolean;

    /** Sends a notice to the address the account had. Unticked, none is sent. */
    readonly notifyPreviousAddress: boolean;
};
