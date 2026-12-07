/**
 * What the profile page's "change my password" form sends: the fields
 * ChangePasswordRequest validates, as they travel in JSON.
 * The browser's code imports this file, so it imports nothing the
 * server runs on.
 */
export type ChangePasswordInput = {
    readonly currentPassword: string;
    readonly password: string;

    /** The new password typed a second time. The server checks that the two match. */
    readonly passwordConfirmation: string;
};
