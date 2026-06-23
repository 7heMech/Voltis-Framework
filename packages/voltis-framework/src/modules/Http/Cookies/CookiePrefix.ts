/**
 * The browser-enforced cookie name prefixes and the attributes each one
 * demands (RFC 6265bis §4.1.3 "Cookie Name Prefixes").
 *
 * The browser rejects any `Set-Cookie` whose name carries a prefix it does not
 * satisfy — and rejection means the header is ignored **entirely**, so even a
 * deletion (`Max-Age=0`) cookie that violates the rules silently fails to
 * delete. Both the outbound attribute validator (`CookieManager`) and the
 * deletion builder (`HttpResponse.expireCookie`) key off these definitions, so
 * the rule lives here once rather than as duplicated string literals.
 *
 * The two prefixes:
 *   - `__Secure-` — requires `Secure`.
 *   - `__Host-`   — requires `Secure`, `Path=/`, and NO `Domain` (host-only).
 */
export class CookiePrefix
{
    public static readonly displayName: string = "CookiePrefix";

    public static readonly HOST: string = "__Host-";
    public static readonly SECURE: string = "__Secure-";

    /**
     * Whether `name` carries a prefix that requires the `Secure` attribute —
     * true for both `__Host-` and `__Secure-`.
     */
    public static requiresSecure(name: string): boolean
    {
        return name.startsWith(CookiePrefix.HOST) || name.startsWith(CookiePrefix.SECURE);
    }

    /**
     * Whether `name` carries the `__Host-` prefix, which pins the cookie to a
     * fixed scope: `Path=/`, host-only, no `Domain`.
     */
    public static isHostScoped(name: string): boolean
    {
        return name.startsWith(CookiePrefix.HOST);
    }

    /**
     * Whether `name` carries the `__Secure-` prefix specifically (requires
     * `Secure`, but not the stricter host-only scope of `__Host-`).
     */
    public static isSecureScoped(name: string): boolean
    {
        return name.startsWith(CookiePrefix.SECURE);
    }
}
