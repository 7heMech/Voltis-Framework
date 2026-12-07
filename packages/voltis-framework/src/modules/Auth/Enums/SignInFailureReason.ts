/**
 * Why a sign-in failed, as `SignInFailedEvent` reports it to the app's
 * own listeners. The visitor is never told which: every way a sign-in
 * with a password fails is answered with one message, after the same
 * amount of work, and every way a magic link fails with another.
 *
 * A sign-in with an address and a password:
 *
 * - `UnknownAddress`: no user has the address, or it is not an address.
 * - `WrongPassword`: the password does not match the user's.
 * - `NoPassword`: the account has no password yet.
 * - `UnreadableHash`: the user's stored hash is not one the hashing
 *   module can read.
 *
 * A sign-in with a magic link:
 *
 * - `MagicLinkUnusable`: the token is no link's, or its link was used,
 *   has expired, was replaced by a newer one, was sent to an address
 *   the account has since moved away from, or belongs to a user who is
 *   gone.
 * - `MagicLinkUnverifiedAddress`: the link's user has an address that
 *   is not verified, and a magic link signs in a verified address only.
 */
export const SignInFailureReason = {
    UnknownAddress: "unknown-address",
    WrongPassword: "wrong-password",
    NoPassword: "no-password",
    UnreadableHash: "unreadable-hash",
    MagicLinkUnusable: "magic-link-unusable",
    MagicLinkUnverifiedAddress: "magic-link-unverified-address",
} as const;

export type SignInFailureReason = typeof SignInFailureReason[keyof typeof SignInFailureReason];
