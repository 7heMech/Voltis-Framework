/**
 * How a page's links are shaped beyond the page parameters. Every link
 * starts from the CURRENT request's URL — proxy-aware origin, forwarded
 * base path, path and query — so a client's filters survive from page
 * to page; these options adjust what that URL becomes. Each is judged
 * once, where the links are set up, and refused with
 * `PaginationOptionError` naming the option.
 */
export type PageLinkOptions = {
    /**
     * Extra query values written into every link — over the request's
     * own value for the same key, beneath the page parameters. A key
     * here may not name a page parameter. Strings only: a link is a
     * URL, and a query carries text.
     */
    readonly query?: Readonly<Record<string, string>>;
    /**
     * A fragment appended to every link — `results` becomes `#results`.
     * No `#`, whitespace or control characters.
     */
    readonly fragment?: string;
    /**
     * A same-origin, path-absolute path that replaces the request's own
     * in every link (`/v2/users`); a forwarded base path stays in front
     * of it. No scheme, authority, query or fragment, and no `.` or `..`
     * segment — the URL parser would resolve one, and a link is written
     * as the resolved path it names.
     */
    readonly path?: string;
};
