/** The options of `Auth.deleteUser()`. */
export type DeleteUserOptions = {
    /**
     * `true` deletes the user's row whatever the users table declares,
     * a retired user's row included. Left out, or `false`, the row is
     * retired and kept when the table has soft deletes, and deleted
     * otherwise.
     */
    readonly hardDelete?: boolean;
};
