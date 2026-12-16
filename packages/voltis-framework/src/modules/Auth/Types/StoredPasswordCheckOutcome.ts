import type { SignInFailureReason } from "#voltis/modules/Auth/Enums/SignInFailureReason";

/**
 * What checking a password against a user's stored hash came to:
 *
 * - `matched`: the password is the user's. `verifiedHash` is the hash
 *   it was checked against, which guards a write that replaces it.
 * - `failed`: it is not, for `reason`: there is no user, the account
 *   has no password, the stored hash cannot be read, or the password is
 *   wrong.
 */
export type StoredPasswordCheckOutcome =
    | {
        readonly outcome: "matched";

        /** The password as it was given, well-formed text. */
        readonly password: string;
        readonly verifiedHash: string;
    }
    | { readonly outcome: "failed"; readonly reason: SignInFailureReason };
