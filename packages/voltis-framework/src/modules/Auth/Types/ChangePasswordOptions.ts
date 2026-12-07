/** The options of `context.auth.changePassword()`. */
export type ChangePasswordOptions = {
    /**
     * `false` leaves the user's other sessions as they are. Left out, or
     * `true`, every session but the one making the change is signed out.
     */
    readonly invalidateOtherSessions?: boolean;
};
