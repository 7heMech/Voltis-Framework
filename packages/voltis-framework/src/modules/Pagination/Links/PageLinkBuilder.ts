import type { HttpRequest } from "#voltis/modules/Http/HttpRequest";
import { SameOriginPath } from "#voltis/modules/Http/Url/SameOriginPath";
import { Uri } from "#voltis/modules/Http/Url/Uri";
import { PaginationOptionError } from "#voltis/modules/Pagination/Errors/PaginationOptionError";
import { PageFieldGuards } from "#voltis/modules/Pagination/Internal/PageFieldGuards";
import type { PageLinkOptions } from "#voltis/modules/Pagination/Links/Types/PageLinkOptions";

/**
 * The one place a pagination link touches the request URL.
 *
 * Every link is the CURRENT request's URL as `request.url.fullWithQuery`
 * renders it — the proxy-aware origin, a trusted `X-Forwarded-Prefix`
 * base path, the path and the query — with the page parameters written
 * over the query. A client's filters therefore survive from page to
 * page, and a link matches how the client reached the page; the
 * request-independent `UrlGenerator`, built on `app.url`, plays no part.
 *
 * The link options are judged once, here, so a bad option fails at the
 * call that passed it rather than on the first link built:
 *  - `links.query` is written over the request's query BENEATH the page
 *    parameters and may not name one — a caller's extras can never
 *    clobber a page parameter, and no page parameter can be pinned
 *    through an option.
 *  - `links.path` must be a same-origin, path-absolute reference with
 *    no `.` or `..` segment (percent-encoded forms included). It is
 *    judged by `SameOriginPath`, never coerced: a rewritten path would
 *    link somewhere the caller did not name — and the URL parser
 *    resolves dot segments, so `/../x` behind a forwarded base path
 *    would climb out of the mount the base path names. It replaces the
 *    request's path, with the forwarded base path put back in front of
 *    it.
 *  - `links.fragment` is appended after `#`.
 *
 * With neither `path` nor `fragment` set, the `fullWithQuery` string is
 * returned exactly as rendered; otherwise the URL is rebuilt through
 * `Uri`.
 */
export class PageLinkBuilder
{
    public static readonly displayName: string = "PageLinkBuilder";

    // What a path may not carry: control characters and whitespace, DEL,
    // a query or fragment delimiter, and a backslash (which the URL
    // parser would silently turn into a slash) — the class the
    // forwarded-prefix resolver refuses, for the same reasons.
    private static readonly PATH_REFUSED_CHARACTERS: RegExp = /[\u0000-\u0020\u007f?#\\]/;
    private static readonly FRAGMENT_REFUSED_CHARACTERS: RegExp = /[\u0000-\u0020\u007f#]/;

    // The URL parser reads `%2e` (either case) as `.` inside a path
    // segment, so `.%2e` and `%2e%2e` are `..` as much as `..` is.
    private static readonly PERCENT_ENCODED_DOT: RegExp = /%2e/gi;

    private readonly request: HttpRequest;
    private readonly options: PageLinkOptions;

    public constructor(request: HttpRequest, pageParameterNames: readonly string[], options: PageLinkOptions = {})
    {
        PageLinkBuilder.validateQuery(options.query, pageParameterNames);
        PageLinkBuilder.validatePath(options.path);
        PageLinkBuilder.validateFragment(options.fragment);

        this.request = request;
        this.options = options;
    }

    /**
     * The link with `pageParameters` written over the request's query. A
     * parameter given as an empty array is REMOVED — how a keyset link
     * drops the cursor of the opposite direction.
     */
    public url(pageParameters: Readonly<Record<string, string | readonly string[]>>): string
    {
        const url = this.request.url.fullWithQuery({ ...this.options.query, ...pageParameters });

        if (this.options.path === undefined && this.options.fragment === undefined)
        {
            return url;
        }

        let uri = Uri.of(url);

        if (this.options.path !== undefined)
        {
            uri = uri.withPath(`${this.request.url.basePath}${this.options.path}`);
        }

        if (this.options.fragment !== undefined)
        {
            uri = uri.withFragment(this.options.fragment);
        }

        return uri.toString();
    }

    private static validateQuery(query: PageLinkOptions["query"], pageParameterNames: readonly string[]): void
    {
        if (query === undefined)
        {
            return;
        }

        if (typeof query !== "object" || query === null || Array.isArray(query))
        {
            throw new PaginationOptionError(
                "links.query",
                `takes an object of string values — received ${PageFieldGuards.describe(query)}.`
            );
        }

        for (const key of Object.keys(query))
        {
            if (key.length === 0)
            {
                throw new PaginationOptionError("links.query", "received an empty key — a key names a query parameter.");
            }

            if (pageParameterNames.includes(key))
            {
                throw new PaginationOptionError(
                    "links.query",
                    `received the key '${key}', which names a page parameter — the links own it; remove it.`
                );
            }

            if (typeof query[key] !== "string")
            {
                throw new PaginationOptionError(
                    `links.query.${key}`,
                    `takes a string — received ${PageFieldGuards.describe(query[key])}.`
                );
            }
        }
    }

    private static validatePath(path: PageLinkOptions["path"]): void
    {
        if (path === undefined)
        {
            return;
        }

        if (typeof path !== "string" || path.length === 0)
        {
            throw new PaginationOptionError(
                "links.path",
                `takes a same-origin path such as '/v2/users' — received ${PageFieldGuards.describe(path)}.`
            );
        }

        if (SameOriginPath.coerce(path) !== path)
        {
            throw new PaginationOptionError(
                "links.path",
                `received ${PageFieldGuards.describe(path)} — use a same-origin, path-absolute reference such as '/v2/users' ` +
                "(no scheme or authority)."
            );
        }

        if (PageLinkBuilder.PATH_REFUSED_CHARACTERS.test(path))
        {
            throw new PaginationOptionError(
                "links.path",
                `received ${PageFieldGuards.describe(path)} — a path carries no query, fragment, backslash, whitespace ` +
                "or control character."
            );
        }

        if (PageLinkBuilder.hasDotSegment(path))
        {
            throw new PaginationOptionError(
                "links.path",
                `received ${PageFieldGuards.describe(path)} — a path carries no '.' or '..' segment; write the resolved path.`
            );
        }
    }

    private static hasDotSegment(path: string): boolean
    {
        return path.split("/").some((segment) => {
            const decoded = segment.replace(PageLinkBuilder.PERCENT_ENCODED_DOT, ".");

            return decoded === "." || decoded === "..";
        });
    }

    private static validateFragment(fragment: PageLinkOptions["fragment"]): void
    {
        if (fragment === undefined)
        {
            return;
        }

        if (typeof fragment !== "string" || fragment.length === 0)
        {
            throw new PaginationOptionError(
                "links.fragment",
                `takes the text after '#', such as 'results' — received ${PageFieldGuards.describe(fragment)}.`
            );
        }

        if (PageLinkBuilder.FRAGMENT_REFUSED_CHARACTERS.test(fragment))
        {
            throw new PaginationOptionError(
                "links.fragment",
                `received ${PageFieldGuards.describe(fragment)} — a fragment carries no '#', whitespace or control character.`
            );
        }
    }
}
