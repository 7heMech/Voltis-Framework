import type { Instant } from "@voltis/modules/DateTime/Instant";
import { CookieProtection } from "@voltis/modules/Http/Cookies/Enums/CookieProtection";
import { CookieSameSite } from "@voltis/modules/Http/Cookies/Enums/CookieSameSite";
import { InvalidCookieAttributesError } from "@voltis/modules/Http/Cookies/Errors/InvalidCookieAttributesError";
import { InvalidCookieNameError } from "@voltis/modules/Http/Cookies/Errors/InvalidCookieNameError";

/**
 * The attributes a cookie may carry, stored present-only — an absent field
 * means "not set, resolve the policy default at flush" (mirroring how
 * `CacheControl` stores only the directives that were applied). `secure`,
 * `httpOnly`, `sameSite`, `path`, `domain`, and `partitioned` all fall back
 * to `http.cookies.defaults.*` when absent; `expires` / `maxAge` simply stay
 * unset (a session cookie). `hostOnly` is the one attribute that turns a
 * default off: with it, `http.cookies.defaults.domain` is never applied.
 */
export type CookieAttributes = {
    readonly domain?: string;
    readonly hostOnly?: boolean;
    readonly path?: string;
    readonly expires?: Instant;
    readonly maxAge?: number;
    readonly secure?: boolean;
    readonly httpOnly?: boolean;
    readonly sameSite?: CookieSameSite;
    readonly partitioned?: boolean;
};

/**
 * An immutable cookie value object with a fluent builder — the thing the
 * serializer turns into a `Set-Cookie` header.
 *
 * Construction starts at {@link Cookie.create}; every builder method returns a
 * NEW instance (the object is never mutated in place), matching the
 * `CacheControl` value-object convention. Only explicitly-set attributes are
 * stored — the `CookieManager` merges the secure-by-default policy values for
 * anything left unset at flush time, so the value object itself stays free of
 * config and app-environment concerns.
 *
 *     Cookie.create("session", token)              // encrypted (Auto), HttpOnly, Lax, "/"
 *     Cookie.create("locale", "en-GB").signed()    // readable + tamper-evident
 *     Cookie.create("theme", "dark").plain().maxAge(31536000)
 *
 * The protection mode (`.encrypted()` / `.signed()` / `.plain()`, default
 * `Auto`) selects how the value is protected on the wire; see
 * {@link CookieProtection}.
 */
export class Cookie
{
    public static readonly displayName: string = "Cookie";

    // RFC 7230 token charset — the legal characters for a cookie name
    // (rfc6265bis defers the name grammar to `token`). Anything outside this
    // set (whitespace, control chars, separators like ";", "=", ",") is
    // rejected eagerly so a bad name never reaches the wire.
    private static readonly NAME_TOKEN_PATTERN: RegExp = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

    private constructor(
        private readonly cookieName: string,
        private readonly cookieValue: string,
        private readonly cookieProtection: CookieProtection,
        private readonly cookieAttributes: CookieAttributes
    )
    {
    }

    /**
     * Begin building a cookie. The name must be a valid RFC 6265 token —
     * `InvalidCookieNameError` is thrown eagerly otherwise. The protection
     * mode starts as `Auto` (encrypted unless excepted); attributes start
     * empty and resolve to the secure-by-default policy at flush.
     */
    public static create(name: string, value: string): Cookie
    {
        if (Cookie.NAME_TOKEN_PATTERN.test(name) === false)
        {
            throw new InvalidCookieNameError(name);
        }

        return new Cookie(name, value, CookieProtection.Auto, {});
    }

    public get name(): string
    {
        return this.cookieName;
    }

    public get value(): string
    {
        return this.cookieValue;
    }

    public get protection(): CookieProtection
    {
        return this.cookieProtection;
    }

    public get attributes(): CookieAttributes
    {
        return this.cookieAttributes;
    }

    // -------------------------------------------------------------
    // Attribute builders — each returns a NEW Cookie (immutable).
    // -------------------------------------------------------------

    /**
     * Scope the cookie to a domain (and its subdomains). Omit for a host-only
     * cookie (the more secure default). Forbidden on a `__Host-` cookie.
     */
    public domain(domain: string): Cookie
    {
        return this.withAttributes({ domain: domain, hostOnly: false });
    }

    /**
     * Keep the cookie to the host that set it, whatever
     * `http.cookies.defaults.domain` says: no `Domain` attribute is sent, so
     * a browser never sends the cookie to a subdomain. A cookie that sets no
     * domain is host-only too, but only while the configured default has
     * none. Replaces a domain set earlier on the same cookie.
     */
    public hostOnly(): Cookie
    {
        // `Object.fromEntries` types its result as a record of any strings:
        // these are this cookie's own attributes, less the domain.
        const attributesWithoutDomain = Object.fromEntries(
            Object.entries(this.cookieAttributes).filter(([attributeName]) => attributeName !== "domain")
        ) as CookieAttributes;

        return new Cookie(
            this.cookieName,
            this.cookieValue,
            this.cookieProtection,
            { ...attributesWithoutDomain, hostOnly: true }
        );
    }

    /**
     * Scope the cookie to a URL path. Defaults to `/` (resolved at flush) when
     * not set; `__Host-` cookies require exactly `/`.
     */
    public path(path: string): Cookie
    {
        return this.withAttributes({ path: path });
    }

    /**
     * Set an absolute expiry via an {@link Instant}. Prefer {@link maxAge} for
     * new code (browsers favour `Max-Age` when both are present); `Expires` is
     * the legacy companion. Omit both for a session cookie.
     */
    public expires(instant: Instant): Cookie
    {
        return this.withAttributes({ expires: instant });
    }

    /**
     * Set the lifetime in seconds from now (`Max-Age`). Must be a non-negative
     * integer; `0` expires the cookie immediately (prefer
     * `response.expireCookie(...)` for deletion, which also matches attributes).
     */
    public maxAge(seconds: number): Cookie
    {
        if (Number.isInteger(seconds) === false || seconds < 0)
        {
            throw new InvalidCookieAttributesError(
                this.cookieName,
                `maxAge must be a non-negative integer number of seconds, received ${seconds}.`
            );
        }

        return this.withAttributes({ maxAge: seconds });
    }

    /**
     * Mark the cookie `Secure` (sent only over HTTPS). Pass `false` to force
     * it off even when the policy default would set it. When neither is
     * called, the `http.cookies.defaults.secure` policy decides (on in
     * production by default).
     */
    public secure(secure: boolean = true): Cookie
    {
        return this.withAttributes({ secure: secure });
    }

    /**
     * Mark the cookie `HttpOnly` (kept off `document.cookie`). Defaults to on
     * via policy; pass `false` to expose it to client JS.
     */
    public httpOnly(httpOnly: boolean = true): Cookie
    {
        return this.withAttributes({ httpOnly: httpOnly });
    }

    /**
     * Set the `SameSite` attribute. `None` requires `Secure` (enforced at
     * flush). Defaults to `Lax` via policy.
     */
    public sameSite(sameSite: CookieSameSite): Cookie
    {
        return this.withAttributes({ sameSite: sameSite });
    }

    /**
     * Mark the cookie `Partitioned` (CHIPS — partitioned by top-level site).
     * Requires `Secure` (enforced at flush) and is recommended alongside the
     * `__Host-` prefix.
     */
    public partitioned(partitioned: boolean = true): Cookie
    {
        return this.withAttributes({ partitioned: partitioned });
    }

    // -------------------------------------------------------------
    // Protection-mode builders.
    // -------------------------------------------------------------

    /**
     * Encrypt the value (AEAD), whatever the policy would choose for an
     * `Auto` cookie. Encryption needs the read side to decrypt, so a cookie
     * whose name is on `http.cookies.except`, or any cookie while
     * `http.cookies.encrypt` is false or no encryption is configured, is
     * written plain instead, with a warning.
     */
    public encrypted(): Cookie
    {
        return this.withProtection(CookieProtection.Encrypted);
    }

    /**
     * Sign the value (readable + tamper-evident) rather than encrypt it.
     * Written plain instead, with a warning, in the same cases as
     * {@link encrypted}.
     */
    public signed(): Cookie
    {
        return this.withProtection(CookieProtection.Signed);
    }

    /** Write the value verbatim — no encryption, no signature. */
    public plain(): Cookie
    {
        return this.withProtection(CookieProtection.Plain);
    }

    private withAttributes(changes: Partial<CookieAttributes>): Cookie
    {
        return new Cookie(
            this.cookieName,
            this.cookieValue,
            this.cookieProtection,
            { ...this.cookieAttributes, ...changes }
        );
    }

    private withProtection(protection: CookieProtection): Cookie
    {
        return new Cookie(this.cookieName, this.cookieValue, protection, this.cookieAttributes);
    }
}
