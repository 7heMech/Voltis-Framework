import type { Instant } from "#voltis/modules/DateTime/Instant";
import type { CookieSameSite } from "#voltis/modules/Http/Cookies/Enums/CookieSameSite";

/**
 * The fully-resolved attributes a cookie is serialised with — produced by the
 * `CookieManager` after merging per-cookie attributes with the policy
 * defaults. `domain` / `expires` / `maxAge` may be absent (host-only / session
 * cookie); everything else is concrete.
 */
export type ResolvedSetCookieAttributes = {
    readonly domain: string | undefined;
    readonly path: string;
    readonly expires: Instant | undefined;
    readonly maxAge: number | undefined;
    readonly secure: boolean;
    readonly httpOnly: boolean;
    readonly sameSite: CookieSameSite;
    readonly partitioned: boolean;
};

/**
 * Serialises one cookie into a single `Set-Cookie` header value (never
 * comma-joined — each cookie is its own header).
 *
 * Wraps Bun's `Cookie`, which owns the fiddly RFC rules: cookie-octet
 * value-encoding (percent-encoding anything outside the cookie-octet set, so
 * base64url ciphertext and signed tokens pass through untouched while
 * arbitrary plaintext is escaped) and `Expires` date formatting. The value
 * passed here is already protection-applied (encrypted / signed / plain) by
 * the `CookieManager`.
 *
 * Stateless — a pure function from (name, value, attributes) to a header
 * string.
 */
export class SetCookieSerializer
{
    public static readonly displayName: string = "SetCookieSerializer";

    public static serialize(name: string, value: string, attributes: ResolvedSetCookieAttributes): string
    {
        const init: Bun.CookieInit = {
            path:        attributes.path,
            secure:      attributes.secure,
            httpOnly:    attributes.httpOnly,
            partitioned: attributes.partitioned,
            // Bun accepts the lower-case spellings and re-emits the canonical
            // capitalised header form (e.g. "lax" -> "SameSite=Lax").
            sameSite:    attributes.sameSite.toLowerCase() as "lax" | "strict" | "none",
            // `exactOptionalPropertyTypes` — only attach the optional keys when
            // present, never as an explicit `undefined`.
            ...(attributes.domain !== undefined ? { domain: attributes.domain } : {}),
            ...(attributes.expires !== undefined ? { expires: attributes.expires.toDate() } : {}),
            ...(attributes.maxAge !== undefined ? { maxAge: attributes.maxAge } : {}),
        };

        return new Bun.Cookie(name, value, init).serialize();
    }
}
