import type { SentRequest, SessionKernelHarness, SessionRequestOptions } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";

/**
 * A client of a `SessionKernelHarness` that holds the session cookie as a
 * browser does: it takes the cookie a response sets, drops it when a
 * response expires it, and sends what it holds with every request.
 */
export class SessionBrowser
{
    public static readonly displayName: string = "SessionBrowser";

    /** The `Accept` header a browser sends when it asks for a page. */
    public static readonly BROWSER_PAGE_ACCEPT: string =
        "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

    /** The `Cookie` header this client sends, or `null` when it holds no session cookie. */
    public cookieHeader: string | null = null;

    public constructor(private readonly harness: SessionKernelHarness, private readonly cookieName: string) {}

    public async send(path: string, options: Omit<SessionRequestOptions, "cookieHeader"> = {}): Promise<SentRequest>
    {
        const sent = await this.harness.send(path, { ...options, cookieHeader: this.cookieHeader });

        if (sent.sessionSetCookie !== null)
        {
            const value = sent.sessionSetCookie.slice(this.cookieName.length + 1).split(";")[0] ?? "";
            const isExpiry = value === "" || /;\s*max-age=0(;|$)/iu.test(sent.sessionSetCookie);

            this.cookieHeader = isExpiry ? null : `${this.cookieName}=${value}`;
        }

        return sent;
    }

    /**
     * Submits a form as a browser does: a `POST` of the fields,
     * URL-encoded, asking for an HTML page, from the page at `refererPath`
     * when one is given. The answer is handed back as it is: a redirect is
     * never followed, so a case reads its status and `Location` first.
     */
    public async submitForm(
        path: string,
        fields: Readonly<Record<string, string>>,
        options: { readonly refererPath?: string; readonly headers?: Record<string, string> } = {}
    ): Promise<SentRequest>
    {
        return await this.send(path, {
            method: "POST",
            body: new URLSearchParams(fields).toString(),
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                "Accept": SessionBrowser.BROWSER_PAGE_ACCEPT,
                ...(options.refererPath === undefined ? {} : { "Referer": `http://app.test${options.refererPath}` }),
                ...(options.headers ?? {}),
            },
        });
    }

    /**
     * Follows the redirect `sent` answered with, as a browser does: a
     * `GET` of the path its `Location` names, asking for an HTML page.
     * Fails when `sent` is not a redirect, or names another origin.
     */
    public async followRedirect(sent: SentRequest): Promise<SentRequest>
    {
        const location = sent.response.headers.get("Location");

        if (sent.response.status < 300 || sent.response.status >= 400 || location === null)
        {
            throw new Error(`SessionBrowser was asked to follow a ${sent.response.status} answer, which is not a redirect.`);
        }

        const target = new URL(location, "http://app.test");

        if (target.origin !== "http://app.test")
        {
            throw new Error(`SessionBrowser was asked to follow a redirect to another origin, ${target.origin}.`);
        }

        return await this.send(`${target.pathname}${target.search}`, {
            headers: { "Accept": SessionBrowser.BROWSER_PAGE_ACCEPT },
        });
    }
}
