/**
 * The `SameSite` cookie attribute (rfc6265bis §5.4.7) — controls whether a
 * cookie is sent on cross-site requests.
 *
 *   - `Lax`    — sent on top-level navigations to the origin site, withheld
 *                on cross-site subrequests. The framework default: a sensible
 *                CSRF-hardening floor that does not break ordinary links.
 *   - `Strict` — withheld on every cross-site request, including top-level
 *                navigations from another site.
 *   - `None`   — sent on all requests, including cross-site. Browsers require
 *                `Secure` alongside `None`, which the framework enforces.
 *
 * The values are the canonical capitalised header spellings; the serializer
 * lower-cases them for Bun's cookie API, which re-emits the capitalised form.
 */
export const CookieSameSite = {
    Lax:    "Lax",
    Strict: "Strict",
    None:   "None",
} as const;

export type CookieSameSite = typeof CookieSameSite[keyof typeof CookieSameSite];
