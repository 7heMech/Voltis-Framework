/**
 * How a user came to be signed in, as `UserSignedInEvent` reports it:
 *
 * - `Password`: `context.auth.authenticate()` checked an address and a
 *   password.
 * - `MagicLink`: `context.auth.authenticateWithMagicLink()` used a link
 *   sent to the user's address.
 * - `Direct`: the app signed the user in itself, with
 *   `context.auth.establishSession()` or by attaching the user to the
 *   session directly, as it does for a user who has just signed up.
 */
export const SignInMethod = {
    Password: "password",
    MagicLink: "magic-link",
    Direct: "direct",
} as const;

export type SignInMethod = typeof SignInMethod[keyof typeof SignInMethod];
