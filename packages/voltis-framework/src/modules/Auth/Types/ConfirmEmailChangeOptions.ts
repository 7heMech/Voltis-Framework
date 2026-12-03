/** The options of `context.auth.confirmEmailChange()`. */
export type ConfirmEmailChangeOptions = {
    /**
     * `false` leaves the user's other sessions as they are. Left out, or
     * `true`, every session but the one confirming the change is signed
     * out.
     */
    readonly invalidateOtherSessions?: boolean;
};
