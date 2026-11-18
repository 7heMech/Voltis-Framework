/**
 * What the URL scheme guard decided about one URL. A blocked URL names
 * its scheme, in lower case, for the log line.
 */
export type UrlSchemeVerdict =
    | { readonly outcome: "allowed" }
    | { readonly outcome: "blocked"; readonly scheme: string };
