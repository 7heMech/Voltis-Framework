/** What `context.auth.changePassword()` takes. */
export type ChangePasswordInput = {
    /** The signed-in user's current password, which is checked first. */
    readonly currentPassword: string;

    /** The new password, kept exactly as given. */
    readonly password: string;
};
