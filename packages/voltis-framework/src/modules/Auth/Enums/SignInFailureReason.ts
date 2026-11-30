/**
 * Why a sign-in with an address and a password failed, as
 * `SignInFailedEvent` reports it to the app's own listeners. The
 * visitor is never told which: every one is answered with the same
 * message, after the same amount of work.
 *
 * - `UnknownAddress`: no user has the address, or it is not an address.
 * - `WrongPassword`: the password does not match the user's.
 * - `NoPassword`: the account has no password yet.
 * - `UnreadableHash`: the user's stored hash is not one the hashing
 *   module can read.
 */
export const SignInFailureReason = {
    UnknownAddress: "unknown-address",
    WrongPassword: "wrong-password",
    NoPassword: "no-password",
    UnreadableHash: "unreadable-hash",
} as const;

export type SignInFailureReason = typeof SignInFailureReason[keyof typeof SignInFailureReason];
