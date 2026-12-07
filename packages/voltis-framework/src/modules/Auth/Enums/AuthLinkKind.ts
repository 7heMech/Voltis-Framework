/**
 * The two kinds of link the Auth module mails, each kept in a table of
 * its own:
 *
 * - `PasswordReset`: a link that sets a password, kept in the table
 *   `auth.passwords.table` names. A reset link and a first-password
 *   link are both of this kind: they differ in how long they last and
 *   in the page they open, and are used by the same call.
 * - `MagicLink`: a link that signs its user in, kept in the table
 *   `auth.magicLinks.table` names.
 */
export const AuthLinkKind = {
    PasswordReset: "password-reset",
    MagicLink: "magic-link",
} as const;

export type AuthLinkKind = typeof AuthLinkKind[keyof typeof AuthLinkKind];
