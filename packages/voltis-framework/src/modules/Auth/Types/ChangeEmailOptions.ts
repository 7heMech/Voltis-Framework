/** The options of `Auth.changeEmail()`. Each turns off one of its safe defaults. */
export type ChangeEmailOptions = {
    /**
     * `true` marks the new address verified. Left out, or `false`, it
     * is unverified, since nobody has proved they own it.
     */
    readonly emailVerified?: boolean;

    /**
     * `false` leaves the user's sessions as they are. Left out, or
     * `true`, the user is signed out everywhere.
     */
    readonly invalidateSessions?: boolean;

    /**
     * `false` sends no notice to the address the account had. Left out,
     * or `true`, a notice is sent to it when it had been verified.
     */
    readonly notifyPreviousAddress?: boolean;
};
