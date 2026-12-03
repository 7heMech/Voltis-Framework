/**
 * A user as the admin's list shows one: what AdminUserResource builds.
 * The browser's code imports this file, so it imports nothing the
 * server runs on.
 */
export type AdminUserJson = {
    readonly id: number;
    readonly email: string;
    readonly firstName: string;
    readonly lastName: string;
    readonly isEmailVerified: boolean;
    readonly isAdmin: boolean;

    /** Whether the account has a password. One made by an admin has none until its owner sets one. */
    readonly hasPassword: boolean;
};

/** What creating a user answers: the user, and what became of the email with their first-password link. */
export type CreatedUserJson = {
    readonly user: AdminUserJson;

    /**
     * 'requested' when the link is on its way, 'too-soon',
     * 'already-has-password', or 'send-failed' when the email is sent
     * inside the request and could not be.
     */
    readonly firstPasswordLink: 'requested' | 'too-soon' | 'already-has-password' | 'send-failed';
};
