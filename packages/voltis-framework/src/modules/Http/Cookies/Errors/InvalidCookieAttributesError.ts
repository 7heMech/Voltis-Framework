import { CookieError } from "#voltis/modules/Http/Cookies/Errors/CookieError";

/**
 * Thrown when a cookie's resolved attributes are internally inconsistent —
 * principally `SameSite=None` without `Secure` (browsers reject it), or the
 * `Partitioned` (CHIPS) attribute without `Secure` (the spec requires it).
 *
 * Raised by the `CookieManager` at flush, after policy defaults are merged,
 * so it catches both explicitly-set conflicts and ones produced by the
 * resolved `secure` default. Surfaced loudly rather than silently emitting a
 * cookie the browser will drop.
 */
export class InvalidCookieAttributesError extends CookieError
{
    public static override readonly displayName: string = "InvalidCookieAttributesError";

    public override readonly code = "invalid-cookie-attributes" as const;
    public readonly cookieName: string;

    public constructor(cookieName: string, reason: string, options?: { cause?: unknown })
    {
        super(`Invalid attributes for cookie '${cookieName}': ${reason}`, options);
        this.name = "InvalidCookieAttributesError";
        this.cookieName = cookieName;
    }
}
