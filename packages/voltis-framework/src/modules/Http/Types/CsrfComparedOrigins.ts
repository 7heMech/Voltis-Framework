/**
 * What a request said of where it came from, beside the application's
 * own origin it was judged against. A refusal's log record carries
 * these, so a refusal caused by a wrong `app.url` can be told from a
 * request another site sent.
 */
export type CsrfComparedOrigins = {
    /** The request's `Sec-Fetch-Site` header, or `null` when it sent none. */
    readonly secFetchSite: string | null;

    /** The request's `Origin` header as it was sent, or `null` when it sent none. */
    readonly originHeader: string | null;

    /** The origin of `app.url`, or `null` when `app.url` is empty or cannot be read as an address. */
    readonly applicationOrigin: string | null;
};
