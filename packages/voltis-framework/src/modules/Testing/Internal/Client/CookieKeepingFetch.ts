/** One request the browser sent, as a case reads it back: its method, its path with its query, and how it was answered. */
export type BrowserSentRequest = {
    readonly method: string;
    readonly path: string;
    readonly status: number;

    /** The id the server gave the request, from the answer's `X-Request-Id` header, or `null` when it gave none. */
    readonly requestId: string | null;
};

/**
 * A browser's cookies, and the `fetch` `VoltisClient` is given to send
 * through them, for the live tier, where the client talks to a real
 * server over a socket. The client sends `credentials: "same-origin"`
 * and leaves the cookies to the browser, which Bun's own `fetch` has
 * no store for, so the live suites that drive the client need one.
 *
 * Each request goes out with every cookie held, and with
 * `Sec-Fetch-Site: same-origin`, which a browser adds by itself to a
 * request a page makes to its own origin, the only kind the client
 * sends. Each answer's `Set-Cookie` headers are kept, and one that
 * expires a cookie drops it. Cookies are kept by name alone, as a
 * browser keeps them for one host: two servers on `127.0.0.1`, such
 * as two processes of one app, get the same cookies, as two tabs of
 * one browser would send them.
 *
 * Every request is recorded with the status it was answered with and
 * the id the server gave it, so a case can show which requests the
 * client made, such as whether it asked for a CSRF token first or sent
 * a request a second time.
 */
export class CookieKeepingFetch
{
    public static readonly displayName: string = "CookieKeepingFetch";

    /** Every request sent through `fetch`, in the order each was answered. */
    public readonly requests: BrowserSentRequest[] = [];

    private readonly cookiesByName: Map<string, string> = new Map();

    /** The function to give the client as its `fetch` option. */
    public get fetch(): (address: string, init: RequestInit) => Promise<Response>
    {
        return async (address: string, init: RequestInit): Promise<Response> => await this.send(address, init);
    }

    /** The cookies held, as a `Cookie` header, or `null` when none is. */
    public get cookieHeader(): string | null
    {
        if (this.cookiesByName.size === 0)
        {
            return null;
        }

        return [...this.cookiesByName].map(([cookieName, cookieValue]) => `${cookieName}=${cookieValue}`).join("; ");
    }

    /** The value held for the cookie `cookieName`, or `null` when none is. */
    public cookieNamed(cookieName: string): string | null
    {
        return this.cookiesByName.get(cookieName) ?? null;
    }

    /** The requests sent to `path`, with its query, in order. */
    public requestsTo(path: string): readonly BrowserSentRequest[]
    {
        return this.requests.filter((request) => request.path === path);
    }

    private async send(address: string, init: RequestInit): Promise<Response>
    {
        const headers = new Headers(init.headers);
        const cookieHeader = this.cookieHeader;

        if (cookieHeader !== null)
        {
            headers.set("Cookie", cookieHeader);
        }

        if (headers.has("Sec-Fetch-Site") === false)
        {
            headers.set("Sec-Fetch-Site", "same-origin");
        }

        const response = await fetch(address, { ...init, headers: headers });
        const sentTo = new URL(address);

        this.keepCookiesOf(response);
        this.requests.push({
            method: (init.method ?? "GET").toUpperCase(),
            path: `${sentTo.pathname}${sentTo.search}`,
            status: response.status,
            requestId: response.headers.get("X-Request-Id"),
        });

        return response;
    }

    private keepCookiesOf(response: Response): void
    {
        for (const setCookie of response.headers.getSetCookie())
        {
            const [pair = "", ...attributes] = setCookie.split(";");
            const separatorAt = pair.indexOf("=");

            if (separatorAt <= 0)
            {
                continue;
            }

            const cookieName = pair.slice(0, separatorAt).trim();
            const cookieValue = pair.slice(separatorAt + 1).trim();

            if (cookieValue === "" || CookieKeepingFetch.expiresAtOnce(attributes))
            {
                this.cookiesByName.delete(cookieName);
            }
            else
            {
                this.cookiesByName.set(cookieName, cookieValue);
            }
        }
    }

    /** Whether a cookie's attributes expire it: a `Max-Age` of none or less, or an `Expires` already past. */
    private static expiresAtOnce(attributes: readonly string[]): boolean
    {
        for (const attribute of attributes)
        {
            const [attributeName = "", attributeValue = ""] = attribute.split("=").map((part) => part.trim());

            if (attributeName.toLowerCase() === "max-age" && Number(attributeValue) <= 0)
            {
                return true;
            }

            if (attributeName.toLowerCase() === "expires" && Date.parse(attributeValue) <= Date.now())
            {
                return true;
            }
        }

        return false;
    }
}
