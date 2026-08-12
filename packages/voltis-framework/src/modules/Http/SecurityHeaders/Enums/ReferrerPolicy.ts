/**
 * The valid `Referrer-Policy` response-header tokens (W3C Referrer Policy) —
 * controls how much of the current URL the browser reveals in the `Referer`
 * request header when the user navigates away or the page loads
 * subresources.
 *
 * The values are the canonical lowercase token spellings the specification
 * mandates on the wire. Follows the const-object + derived-union shape
 * (`HttpMethod`, `CookieSameSite`) so userland can pass a reference
 * (`ReferrerPolicy.NoReferrer`) or the literal token.
 */
export const ReferrerPolicy = {
    /** Never send a `Referer` header at all. */
    NoReferrer: "no-referrer",

    /**
     * Full URL on same-security navigations; nothing on HTTPS→HTTP
     * downgrades. The legacy browser default — leaks full URLs cross-origin.
     */
    NoReferrerWhenDowngrade: "no-referrer-when-downgrade",

    /** Always send only the origin (scheme + host + port), never the path. */
    Origin: "origin",

    /** Full URL same-origin; origin only cross-origin. */
    OriginWhenCrossOrigin: "origin-when-cross-origin",

    /** Full URL same-origin; nothing at all cross-origin. */
    SameOrigin: "same-origin",

    /** Origin only, and nothing on HTTPS→HTTP downgrades. */
    StrictOrigin: "strict-origin",

    /**
     * Full URL same-origin; origin only cross-origin; nothing on HTTPS→HTTP
     * downgrades. The framework default and the modern browser default —
     * useful referrers without cross-origin path leakage.
     */
    StrictOriginWhenCrossOrigin: "strict-origin-when-cross-origin",

    /**
     * Full URL everywhere, including downgrades. The token's own name warns
     * against it — leaks paths and query strings to every destination.
     */
    UnsafeUrl: "unsafe-url",
} as const;

export type ReferrerPolicy = typeof ReferrerPolicy[keyof typeof ReferrerPolicy];

const validReferrerPolicies = new Set<string>(Object.values(ReferrerPolicy));
export function isReferrerPolicy(value: unknown): value is ReferrerPolicy
{
    return typeof value === "string" && validReferrerPolicies.has(value);
}
