/**
 * The emails the Auth module sends, each as the mail class the app
 * named for it in `Auth.configure()`:
 *
 * - `PasswordReset`: a link that resets the user's password.
 * - `FirstPassword`: a link that sets the first password of an account
 *   made with none.
 * - `EmailVerification`: a code the signed-in user types in to prove
 *   their address.
 * - `MagicLink`: a link that signs the user in.
 *
 * A queued auth mail's job carries one of these values, so each is text
 * that never changes once an app has queued one.
 */
export const AuthMailKind = {
    PasswordReset: "password-reset",
    FirstPassword: "first-password",
    EmailVerification: "email-verification",
    MagicLink: "magic-link",
} as const;

export type AuthMailKind = typeof AuthMailKind[keyof typeof AuthMailKind];
