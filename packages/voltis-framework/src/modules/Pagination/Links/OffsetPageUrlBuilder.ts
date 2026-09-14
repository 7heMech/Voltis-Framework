import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import { PaginationOptionError } from "@voltis/modules/Pagination/Errors/PaginationOptionError";
import { PageFieldGuards } from "@voltis/modules/Pagination/Internal/PageFieldGuards";
import { PageLinkBuilder } from "@voltis/modules/Pagination/Links/PageLinkBuilder";
import type { OffsetPageLinks } from "@voltis/modules/Pagination/Links/Types/OffsetPageLinks";
import type { PageLinkOptions } from "@voltis/modules/Pagination/Links/Types/PageLinkOptions";
import type { OffsetPage } from "@voltis/modules/Pagination/OffsetPage";
import type { PaginationParameterNames } from "@voltis/modules/Pagination/Types/PaginationParameterNames";

/**
 * The URL of any page number, and the links of a numbered page, from
 * the current request: the `page` parameter written over the request's
 * query, everything else — the size, the filters — carried as it is.
 *
 * The parameter names are taken as given and written into every link;
 * `size` is reserved with them so no link option can pin it.
 */
export class OffsetPageUrlBuilder
{
    public static readonly displayName: string = "OffsetPageUrlBuilder";

    private readonly linkBuilder: PageLinkBuilder;
    private readonly pageName: string;

    public constructor(
        request: HttpRequest,
        parameterNames: Pick<PaginationParameterNames, "page" | "size">,
        options: PageLinkOptions = {}
    )
    {
        this.linkBuilder = new PageLinkBuilder(request, [parameterNames.page, parameterNames.size], options);
        this.pageName = parameterNames.page;
    }

    /**
     * The URL of page `page` — any positive whole number, never clamped
     * to the last page: a page number is judged when it is asked for,
     * not when it is linked.
     */
    public url(page: number): string
    {
        if (PageFieldGuards.isPositiveSafeInteger(page) === false)
        {
            throw new PaginationOptionError("page", `takes a positive whole number — received ${PageFieldGuards.describe(page)}.`);
        }

        return this.linkBuilder.url({ [this.pageName]: String(page) });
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
}
