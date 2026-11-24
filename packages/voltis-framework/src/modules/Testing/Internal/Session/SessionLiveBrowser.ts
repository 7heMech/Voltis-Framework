import type { Application } from "@voltis/modules/System/Application";
import { SessionLiveApp } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";
import type { SessionLiveAnswer, SessionLiveRequest } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";

/**
 * A client of an app `SessionLiveApp` serves, over a real socket, that
 * holds the session cookie as a browser does: it takes the cookie an
 * answer sets, drops it when an answer expires it, and sends what it
 * holds with every request. It is the live tier's counterpart of
 * `SessionBrowser`, which drives the in-memory harness.
 *
 * A redirect is never followed by itself: `followRedirect()` follows
 * one when the case has read it.
 */
export class SessionLiveBrowser
{
    public static readonly displayName: string = "SessionLiveBrowser";

    /** The `Accept` header a browser sends when it asks for a page. */
    public static readonly BROWSER_PAGE_ACCEPT: string =
        "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

    private static readonly SESSION_COOKIE_NAME: string = "user_session";

    /** The session cookie held, as a `Cookie` header's pair, or `null` for none. */
    public cookie: string | null = null;

    public constructor(private readonly application: Application) {}

    /** Sends a request with the cookie held, and keeps the cookie the answer sets. */
    public async send(method: string, path: string, request: Omit<SessionLiveRequest, "cookie"> = {}): Promise<SessionLiveAnswer>
    {
        const answer = await SessionLiveApp.send(this.application, method, path, { ...request, cookie: this.cookie });

        this.keepSessionCookieOf(answer);

        return answer;
    }

    /** Asks for a page as a browser does. */
    public async visit(path: string): Promise<SessionLiveAnswer>
    {
        return await this.send("GET", path, { headers: { "Accept": SessionLiveBrowser.BROWSER_PAGE_ACCEPT } });
    }

    /**
     * Submits a form as a browser does: a `POST` of the fields,
     * URL-encoded, asking for a page, from the page at `refererPath`
     * when one is given.
     */
    public async submitForm(
        path: string,
        fields: Readonly<Record<string, string>>,
        options: { readonly refererPath?: string; readonly headers?: Record<string, string> } = {}
    ): Promise<SessionLiveAnswer>
    {
        return await this.send("POST", path, {
            body: new URLSearchParams(fields).toString(),
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                "Accept": SessionLiveBrowser.BROWSER_PAGE_ACCEPT,
                ...(options.refererPath === undefined
                    ? {}
                    : { "Referer": new URL(options.refererPath, this.application.serverUrl).href }),
                ...(options.headers ?? {}),
            },
        });
    }

    /**
     * Follows the redirect `answer` is, as a browser does: a `GET` of the
     * path its `Location` names. Fails when `answer` is not a redirect.
     * Only the path is followed, so a `Location` built on `app.url`
     * reaches this server whatever address `app.url` holds.
     */
    public async followRedirect(answer: SessionLiveAnswer): Promise<SessionLiveAnswer>
    {
        const location = answer.headers.get("Location");

        if (answer.status < 300 || answer.status >= 400 || location === null)
        {
            throw new Error(`SessionLiveBrowser was asked to follow a ${answer.status} answer, which is not a redirect.`);
        }

        const target = new URL(location, this.application.serverUrl);

        return await this.visit(`${target.pathname}${target.search}`);
    }

    private keepSessionCookieOf(answer: SessionLiveAnswer): void
    {
        const prefix = `${SessionLiveBrowser.SESSION_COOKIE_NAME}=`;
        const sessionSetCookie = answer.setCookies.find((setCookie) => setCookie.startsWith(prefix));

        if (sessionSetCookie === undefined)
        {
            return;
        }

        const value = sessionSetCookie.slice(prefix.length).split(";")[0] ?? "";
        const isExpiry = value === "" || /;\s*max-age=0(;|$)/iu.test(sessionSetCookie);

        this.cookie = isExpiry ? null : `${prefix}${value}`;
    }
}
