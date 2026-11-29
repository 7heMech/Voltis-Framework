import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import { RequestOrigin } from "@voltis/modules/Session/Enums/RequestOrigin";
import type { RequestOriginReading } from "@voltis/modules/Session/Types/RequestOriginReading";

/**
 * Judges where a request came from, for the CSRF check, from the two
 * headers a browser sets itself and a page's scripts cannot change:
 *
 * - `Sec-Fetch-Site`, when the request has one, decides alone.
 *   `same-origin` is a page of this application, and `none` is the
 *   visitor acting directly. Every other value is another site, a value
 *   this class does not know included: `same-site` is a sibling
 *   subdomain, whose requests carry the session's cookie, so it is
 *   refused like any other origin.
 * - With no `Sec-Fetch-Site`, which is how a browser sends a request to
 *   an address that is not HTTPS or local, an `Origin` header that names
 *   an origin must be the application's own.
 * - With neither header, or with an `Origin` of `null` and no
 *   `Sec-Fetch-Site`, the request says nothing usable, and is `unknown`.
 *   A page served with `Referrer-Policy: no-referrer` sends `null` on
 *   its own form posts, so `null` cannot be read as another site.
 *
 * The application's origin is `app.url`'s, and never the host the
 * request names, which is the client's to set. With an `app.url` that is
 * empty or cannot be read, no `Origin` header can match.
 */
export class CsrfOriginCheck
{
    public static readonly displayName: string = "CsrfOriginCheck";

    private static readonly SEC_FETCH_SITE_HEADER: string = "Sec-Fetch-Site";

    private static readonly ORIGIN_HEADER: string = "Origin";

    /** The `Sec-Fetch-Site` values a request from the application's own pages, or from the visitor directly, carries. */
    private static readonly OWN_PAGE_FETCH_SITES: ReadonlySet<string> = new Set(["same-origin", "none"]);

    /** What a browser sends as `Origin` when it will not name one. */
    private static readonly OPAQUE_ORIGIN: string = "null";

    private readonly applicationOrigin: string | null;

    /** `applicationUrl` is `app.url`, or `null` when the config has none. */
    public constructor(applicationUrl: string | null)
    {
        this.applicationOrigin = CsrfOriginCheck.originOf(applicationUrl);
    }

    public judge(request: HttpRequest): RequestOriginReading
    {
        const secFetchSite = request.header(CsrfOriginCheck.SEC_FETCH_SITE_HEADER);
        const originHeader = request.header(CsrfOriginCheck.ORIGIN_HEADER);

        return {
            origin: this.judgeHeaders(secFetchSite, originHeader),
            comparedOrigins: {
                secFetchSite: secFetchSite,
                originHeader: originHeader,
                applicationOrigin: this.applicationOrigin,
            },
        };
    }

    private judgeHeaders(secFetchSite: string | null, originHeader: string | null): RequestOrigin
    {
        if (secFetchSite !== null)
        {
            return CsrfOriginCheck.OWN_PAGE_FETCH_SITES.has(secFetchSite) ? RequestOrigin.OwnPage : RequestOrigin.AnotherSite;
        }

        if (originHeader === null || originHeader === CsrfOriginCheck.OPAQUE_ORIGIN)
        {
            return RequestOrigin.Unknown;
        }

        return this.isApplicationOrigin(originHeader) ? RequestOrigin.OwnPage : RequestOrigin.AnotherSite;
    }

    /**
     * Whether an `Origin` header names the application's own origin. The
     * two are compared as the URL parser writes an origin, so a default
     * port or a difference of letter case cannot make equal origins
     * differ. A header that holds more than an origin (a path, a query, a
     * user name) is not one a browser sends, and matches nothing.
     */
    private isApplicationOrigin(originHeader: string): boolean
    {
        if (this.applicationOrigin === null)
        {
            return false;
        }

        const parsedOrigin = CsrfOriginCheck.parse(originHeader);

        if (parsedOrigin === null)
        {
            return false;
        }

        const holdsOnlyAnOrigin = parsedOrigin.pathname === "/"
            && parsedOrigin.search === ""
            && parsedOrigin.hash === ""
            && parsedOrigin.username === ""
            && parsedOrigin.password === "";

        return holdsOnlyAnOrigin && parsedOrigin.origin === this.applicationOrigin;
    }

    /** The origin of `app.url`, or `null` when it is empty, missing or not an `http` or `https` address with a host. */
    private static originOf(applicationUrl: string | null): string | null
    {
        if (applicationUrl === null || applicationUrl === "")
        {
            return null;
        }

        const parsedUrl = CsrfOriginCheck.parse(applicationUrl);

        if (parsedUrl === null || (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") || parsedUrl.host === "")
        {
            return null;
        }

        return parsedUrl.origin;
    }

    private static parse(address: string): URL | null
    {
        return URL.canParse(address) ? new URL(address) : null;
    }
}
