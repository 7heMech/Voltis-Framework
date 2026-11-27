/**
 * Where a file an email carries may be read from:
 *
 * - `InsideApplicationRoot`: only from inside the application's root
 *   folder, the default, so a path built from a value cannot reach a
 *   file elsewhere on the host.
 * - `Anywhere`: from anywhere on the host, which a call asks for with
 *   `allowOutsideApplicationRoot: true`.
 */
export const MailFilePlacement = {
    InsideApplicationRoot: "inside-application-root",
    Anywhere: "anywhere",
} as const;

export type MailFilePlacement = typeof MailFilePlacement[keyof typeof MailFilePlacement];
