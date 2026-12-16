import { CookieError } from "#voltis/modules/Http/Cookies/Errors/CookieError";

/**
 * Thrown when a cookie name is not a valid RFC 6265 token — it is empty or
 * contains a control character, whitespace, or one of the separator
 * characters `( ) < > @ , ; : \ " / [ ] ? = { }`.
 *
 * Raised eagerly by `Cookie.create(...)` so a malformed name fails at the
 * call site rather than producing a `Set-Cookie` header the browser silently
 * rejects. A programmer error, so it throws rather than returning a `Result`.
 */
export class InvalidCookieNameError extends CookieError
{
    public static override readonly displayName: string = "InvalidCookieNameError";

    public override readonly code = "invalid-cookie-name" as const;
    public readonly cookieName: string;

    public constructor(cookieName: string, options?: { cause?: unknown })
    {
        super(
            `Invalid cookie name '${cookieName}': a cookie name must be a non-empty RFC 6265 token ` +
            `(no control characters, no whitespace, and none of ()<>@,;:\\"/[]?={}).`,
            options
        );
        this.name = "InvalidCookieNameError";
        this.cookieName = cookieName;
    }
}
