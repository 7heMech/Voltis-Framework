/**
 * What the page a reset link or a first-password link opens sends: the
 * fields ResetPasswordRequest validates, as they travel in JSON.
 * The browser's code imports this file, so it imports nothing the
 * server runs on.
 */
export type ResetPasswordInput = {
    readonly token: string;
    readonly password: string;

    /** The new password typed a second time. The server checks that the two match. */
    readonly passwordConfirmation: string;
};
