import type { SentRequest, SessionKernelHarness, SessionRequestOptions } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";

/**
 * A client of a `SessionKernelHarness` that holds the session cookie as a
 * browser does: it takes the cookie a response sets, drops it when a
 * response expires it, and sends what it holds with every request.
 */
export class SessionBrowser
{
    public static readonly displayName: string = "SessionBrowser";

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
}
