/**
 * The `SameSite` values the session cookie may take. `none` is not among
 * them: the CSRF middleware refuses every request that would change
 * something unless one of the application's own pages sent it, so a
 * session cookie sent with another site's requests would let that site
 * do nothing more.
 *
 * TODO: add `none` when a front end served from another site is
 * supported (VOLT-862).
 */
export const SessionSameSite = {
    Lax: "lax",
    Strict: "strict",
} as const;

export type SessionSameSite = typeof SessionSameSite[keyof typeof SessionSameSite];
