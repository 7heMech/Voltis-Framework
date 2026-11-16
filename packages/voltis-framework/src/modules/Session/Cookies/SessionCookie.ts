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
 * reaches this cookie. It is always encrypted and always `HttpOnly`.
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
        const cookie = this.withScope(
            Cookie.create(this.settings.cookieName, sessionId)
                .encrypted()
                .httpOnly(true)
                .secure(this.isSentSecure(isSecureRequest))
                .sameSite(this.settings.cookieSameSite === SessionSameSite.Strict ? CookieSameSite.Strict : CookieSameSite.Lax)
                .path(this.settings.cookiePath)
        );

        if (this.settings.cookieExpiresOnClose)
        {
            return cookie;
        }

        const millisecondsLeft = expiresAt.toEpochMilliseconds() - now.toEpochMilliseconds();

        return cookie.maxAge(Math.max(0, Math.floor(millisecondsLeft / 1000)));
    }

    /** With `session.cookie.domain` unset the cookie belongs to the host that set it, and no other. */
    private withScope(cookie: Cookie): Cookie
    {
        return this.settings.cookieDomain === null ? cookie.hostOnly() : cookie.domain(this.settings.cookieDomain);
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
