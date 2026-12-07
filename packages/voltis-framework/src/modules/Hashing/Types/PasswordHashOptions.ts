/** What one call that hashes or checks a password decides for itself. */
export type PasswordHashOptions = {
    /**
     * Whether this call normalises the password to Unicode NFKC before
     * it is hashed or checked. Left out, the call follows the
     * `hashing.normalisePasswords` setting. `false` hashes or checks
     * the password exactly as given, which is how an app checks a hash
     * another system made from a password it did not normalise.
     */
    readonly normalise?: boolean;
};
