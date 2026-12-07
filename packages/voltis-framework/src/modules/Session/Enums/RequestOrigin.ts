/**
 * Where a request came from, as the CSRF check judges it from what the
 * browser says of the request:
 *
 * - `own-page`: a page of this application sent it, or the visitor did
 *   directly, by typing an address or opening a bookmark.
 * - `another-site`: a page of any other origin sent it. A sibling
 *   subdomain is another site.
 * - `unknown`: the request says nothing of where it came from, as one
 *   from a client that is not a browser does.
 */
export const RequestOrigin = {
    OwnPage: "own-page",
    AnotherSite: "another-site",
    Unknown: "unknown",
} as const;

export type RequestOrigin = typeof RequestOrigin[keyof typeof RequestOrigin];
