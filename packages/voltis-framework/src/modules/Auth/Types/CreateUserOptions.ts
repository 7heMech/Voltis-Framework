/** What `Auth.createUser()` can be told beside the user's own values. */
export type CreateUserOptions = {
    /**
     * `true` marks the new user's address verified as the user is made,
     * for an account that needs no verification: one a seeder or an
     * admin makes. Left out, the address is unverified.
     */
    readonly emailVerified?: boolean;
};
