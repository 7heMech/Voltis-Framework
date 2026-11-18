/**
 * What the URL scheme guard decided about one URL:
 *
 * - `allowed`: it is relative to the page, or its scheme is one a page
 *   may link to.
 * - `blocked`: it has a scheme a page may not link to, named in lower
 *   case for the log line.
 * - `unreadable`: what stands before its first ":" could be a scheme,
 *   and holds a character reference the guard does not know, so what the
 *   browser would read there cannot be told.
 */
export type UrlSchemeVerdict =
    | { readonly outcome: "allowed" }
    | { readonly outcome: "blocked"; readonly scheme: string }
    | { readonly outcome: "unreadable" };
