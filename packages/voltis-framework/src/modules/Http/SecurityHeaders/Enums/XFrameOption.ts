/**
 * The valid `X-Frame-Options` response-header values (RFC 7034) — controls
 * which documents may embed the page in a frame, the classic clickjacking
 * defence.
 *
 * The obsolete `ALLOW-FROM` directive is deliberately absent: modern
 * browsers ignore it, and CSP `frame-ancestors` is the standard replacement
 * for origin-scoped framing grants.
 *
 * Follows the const-object + derived-union shape (`HttpMethod`,
 * `CookieSameSite`) so userland can pass a reference
 * (`XFrameOption.SameOrigin`) or the literal spec spelling.
 */
export const XFrameOption = {
    /**
     * The page may only be framed by documents from its own origin. The
     * framework default: blocks cross-site framing without breaking an
     * app that frames its own pages.
     */
    SameOrigin: "SAMEORIGIN",

    /** The page may never be framed, by any document from any origin. */
    Deny: "DENY",
} as const;

export type XFrameOption = typeof XFrameOption[keyof typeof XFrameOption];

const validXFrameOptions = new Set<string>(Object.values(XFrameOption));
export function isXFrameOption(value: unknown): value is XFrameOption
{
    return typeof value === "string" && validXFrameOptions.has(value);
}
