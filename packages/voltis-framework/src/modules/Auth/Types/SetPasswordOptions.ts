/** The options of `Passwords.reset()` and `Passwords.set()`. */
export type SetPasswordOptions = {
    /**
     * `false` leaves the user's sessions as they are. Left out, or
     * `true`, the user is signed out everywhere. A reset on an account
     * whose address was never verified signs the user out everywhere
     * whatever this says.
     */
    readonly invalidateSessions?: boolean;
};
