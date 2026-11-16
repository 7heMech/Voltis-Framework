/**
 * The `SameSite` values the session cookie may take. `none` is not among
 * them: a session cookie sent on cross-site requests needs a check against
 * forged requests that the framework does not yet enforce.
 *
 * TODO: add `none` once the CSRF middleware arrives with the auth work.
 */
export const SessionSameSite = {
    Lax: "lax",
    Strict: "strict",
} as const;

export type SessionSameSite = typeof SessionSameSite[keyof typeof SessionSameSite];
