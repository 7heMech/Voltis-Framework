import { CookieError } from "@voltis/modules/Http/Cookies/Errors/CookieError";

/**
 * Thrown when a cookie whose name carries a browser-enforced security prefix
 * does not satisfy that prefix's constraints (rfc6265bis §4.1.3):
 *
 *   - `__Secure-` requires `Secure`.
 *   - `__Host-`   requires `Secure`, `Path=/`, and NO `Domain` (host-only).
 *
 * Browsers silently ignore a prefixed cookie that breaks these rules, which
 * would fail open. The framework instead rejects it loudly at flush so the
 * misconfiguration surfaces in development rather than as a missing cookie in
 * production.
 */
export class InvalidCookiePrefixError extends CookieError
{
    public static override readonly displayName: string = "InvalidCookiePrefixError";

    public override readonly code = "invalid-cookie-prefix" as const;
    public readonly cookieName: string;

    public constructor(cookieName: string, reason: string, options?: { cause?: unknown })
    {
        super(`Cookie '${cookieName}' violates its name-prefix contract: ${reason}`, options);
        this.name = "InvalidCookiePrefixError";
        this.cookieName = cookieName;
    }
}
