import type { HttpRequest } from "#voltis/modules/Http/HttpRequest";
import { PaginationOptionError } from "#voltis/modules/Pagination/Errors/PaginationOptionError";
import { PageFieldGuards } from "#voltis/modules/Pagination/Internal/PageFieldGuards";
import { PageLinkBuilder } from "#voltis/modules/Pagination/Links/PageLinkBuilder";
import type { OffsetPageLinks } from "#voltis/modules/Pagination/Links/Types/OffsetPageLinks";
import type { PageLinkOptions } from "#voltis/modules/Pagination/Links/Types/PageLinkOptions";
import type { OffsetPage } from "#voltis/modules/Pagination/OffsetPage";
import type { PaginationParameterNames } from "#voltis/modules/Pagination/Types/PaginationParameterNames";

/**
 * The URL of any page number, and the links of a numbered page, from
 * the current request: the `page` parameter written over the request's
 * query, everything else — the size, the filters — carried as it is.
 *
 * The parameter names are taken as given and written into every link;
 * `size` is reserved with them so no link option can pin it.
 *
 * `urlRange()` is bounded by the link-window ceiling the builder is
 * given — `maxLinkWindow`, in pages, or `null` for none. A page's
 * `lastPage` is the client's to grow through the size parameter, so a
 * window spanning the whole set would build as many URLs as the table
 * has pages; the ceiling refuses that at the call, while one URL —
 * `url(n)`, the four links — is never a width question.
 */
export class OffsetPageUrlBuilder
{
    public static readonly displayName: string = "OffsetPageUrlBuilder";

    private readonly linkBuilder: PageLinkBuilder;
    private readonly pageName: string;
    private readonly maxLinkWindow: number | null;

    public constructor(
        request: HttpRequest,
        parameterNames: Pick<PaginationParameterNames, "page" | "size">,
        maxLinkWindow: number | null,
        options: PageLinkOptions = {}
    )
    {
        this.linkBuilder = new PageLinkBuilder(request, [parameterNames.page, parameterNames.size], options);
        this.pageName = parameterNames.page;
        this.maxLinkWindow = maxLinkWindow;
    }

    /**
     * The URL of page `page` — any positive whole number, never clamped
     * to the last page: a page number is judged when it is asked for,
     * not when it is linked.
     */
    public url(page: number): string
    {
        OffsetPageUrlBuilder.requirePageNumber(page, "page");

        return this.linkBuilder.url({ [this.pageName]: String(page) });
    }

    /**
     * The URLs of every page from `start` to `end` inclusive, in order.
     * Both are positive whole numbers with `start` at most `end`, neither
     * clamped to the last page, and the pages from `start` to `end`
     * number at most the link-window ceiling — a wider window is refused
     * naming `end`, never trimmed, so the caller learns the window is too
     * wide rather than rendering a shorter one than it asked for.
     */
    public urlRange(start: number, end: number): readonly { readonly page: number; readonly url: string }[]
    {
        OffsetPageUrlBuilder.requirePageNumber(start, "start");
        OffsetPageUrlBuilder.requirePageNumber(end, "end");

        if (start > end)
        {
            throw new PaginationOptionError("start", `must not exceed end — received ${start} with end ${end}.`);
        }

        const width = end - start + 1;

        if (this.maxLinkWindow !== null && width > this.maxLinkWindow)
        {
            throw new PaginationOptionError(
                "end",
                `a window from ${start} to ${end} spans ${width} pages, past the ${this.maxLinkWindow} that maxLinkWindow allows — ` +
                "narrow the window, or pass maxLinkWindow: null at the call to lift the ceiling for this page."
            );
        }

        const pageUrls: { readonly page: number; readonly url: string }[] = [];

        for (let page = start; page <= end; page++)
        {
            pageUrls.push({ page, url: this.url(page) });
        }

        return pageUrls;
    }

    /**
     * The links of `page`, derived from its own facts: `first` always
     * exists, `previous` and `next` follow `hasPrevious` / `hasNext`, and
     * `last` is `null` exactly when `lastPage` is.
     */
    public linksFor(page: OffsetPage<unknown>): OffsetPageLinks
    {
        return {
            first: this.url(1),
            previous: page.hasPrevious ? this.url(page.page - 1) : null,
            next: page.hasNext ? this.url(page.page + 1) : null,
            last: page.lastPage === null ? null : this.url(page.lastPage),
        };
    }

    private static requirePageNumber(value: number, optionName: string): void
    {
        if (PageFieldGuards.isPositiveSafeInteger(value) === false)
        {
            throw new PaginationOptionError(
                optionName,
                `takes a positive whole number — received ${PageFieldGuards.describe(value)}.`
            );
        }
    }
}
