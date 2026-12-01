/** What `Passwords.reset()` takes: the token a link carried, and the new password. */
export type ResetPasswordInput = {
    /** The token from the link's address, as the link's page posted it. */
    readonly token: string;

    /** The new password, kept exactly as given. */
    readonly password: string;
};
