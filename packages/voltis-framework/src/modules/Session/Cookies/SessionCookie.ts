import type { Instant } from "@voltis/modules/DateTime/Instant";
import { Cookie } from "@voltis/modules/Http/Cookies/Cookie";
import { CookieSameSite } from "@voltis/modules/Http/Cookies/Enums/CookieSameSite";
import { SessionSameSite } from "@voltis/modules/Session/Enums/SessionSameSite";
import type { SessionSettings } from "@voltis/modules/Session/SessionSettings";

/**
 * Builds the session's cookie from `session.cookie.*`.
 *
 * Every attribute is set here, so none is left for the cookie jar's
 * defaults to fill: a jar-wide `domain`, or `httpOnly: false`, never
 * reaches this cookie. It is always `HttpOnly`, and the one that carries
 * an ID is always encrypted. The one that expires the cookie is empty,
 * so it has nothing to encrypt.
 */
export class SessionCookie
{
    public static readonly displayName: string = "SessionCookie";

    public constructor(
        private readonly settings: SessionSettings,
        private readonly isProductionEnvironment: boolean
    ) {}

    /**
     * The cookie that hands a newly issued ID to the browser. It lasts
     * until the session's absolute deadline and no longer, or until the
     * browser closes when `session.cookie.expireOnClose` is on.
     */
    public carrying(sessionId: string, expiresAt: Instant, now: Instant, isSecureRequest: boolean): Cookie
    {
        const cookie = this.withAttributes(Cookie.create(this.settings.cookieName, sessionId).encrypted(), isSecureRequest);

        if (this.settings.cookieExpiresOnClose)
        {
            return cookie;
        }

        const millisecondsLeft = expiresAt.toEpochMilliseconds() - now.toEpochMilliseconds();

        return cookie.maxAge(Math.max(0, Math.floor(millisecondsLeft / 1000)));
    }

    /**
     * The cookie that tells the browser to drop the session cookie it
     * holds: empty, and already expired. A browser removes a cookie only
     * when the path and domain match the ones it was set with, so this one
     * carries the same attributes as `carrying()` gives, and is never built
     * with the cookie jar's defaults, whose domain may differ.
     */
    public expiring(isSecureRequest: boolean): Cookie
    {
        return this.withAttributes(Cookie.create(this.settings.cookieName, "").plain(), isSecureRequest).maxAge(0);
    }

    /**
     * Every attribute the session's cookie has but its lifetime. With
     * `session.cookie.domain` unset the cookie belongs to the host that set
     * it, and no other.
     */
    private withAttributes(cookie: Cookie, isSecureRequest: boolean): Cookie
    {
        const scopedCookie = this.settings.cookieDomain === null
            ? cookie.hostOnly()
            : cookie.domain(this.settings.cookieDomain);

        return scopedCookie
            .httpOnly(true)
            .secure(this.isSentSecure(isSecureRequest))
            .sameSite(this.settings.cookieSameSite === SessionSameSite.Strict ? CookieSameSite.Strict : CookieSameSite.Lax)
            .path(this.settings.cookiePath);
    }

    /**
     * `auto` marks the cookie `Secure` in production, and on any request
     * that arrived over HTTPS, so local development over plain HTTP still
     * gets a cookie the browser will send back.
     */
    private isSentSecure(isSecureRequest: boolean): boolean
    {
        if (this.settings.cookieSecure === "auto")
        {
            return this.isProductionEnvironment || isSecureRequest;
        }

        return this.settings.cookieSecure;
    }
}
