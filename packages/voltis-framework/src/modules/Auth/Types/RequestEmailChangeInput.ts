/** What `context.auth.requestEmailChange()` takes. */
export type RequestEmailChangeInput = {
    /** The address the signed-in user wants their account to have. */
    readonly email: string;

    /** The signed-in user's current password, which is checked before anything is sent. */
    readonly currentPassword: string;
};
