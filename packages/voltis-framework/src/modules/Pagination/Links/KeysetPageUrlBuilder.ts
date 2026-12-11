import type { HttpRequest } from "#voltis/modules/Http/HttpRequest";
import { PageLinkBuilder } from "#voltis/modules/Pagination/Links/PageLinkBuilder";
import type { KeysetPageLinks } from "#voltis/modules/Pagination/Links/Types/KeysetPageLinks";
import type { PageLinkOptions } from "#voltis/modules/Pagination/Links/Types/PageLinkOptions";
import type { Cursor } from "#voltis/modules/Pagination/Types/Cursor";
import type { PaginationParameterNames } from "#voltis/modules/Pagination/Types/PaginationParameterNames";

/**
 * The links that continue a keyset walk from the current request. A
 * next link writes the `after` parameter and REMOVES `before` — and the
 * previous link the mirror — because a page is walked in one direction:
 * the cursor a client arrived by is never carried into the link that
 * leaves the page. Everything else in the request's query — the size,
 * the filters — is carried as it is, so the link reproduces the page's
 * own settings.
 *
 * The parameter names are taken as given and written into every link;
 * `size` is reserved with them so no link option can pin it.
 */
export class KeysetPageUrlBuilder
{
    public static readonly displayName: string = "KeysetPageUrlBuilder";

    private readonly linkBuilder: PageLinkBuilder;
    private readonly afterName: string;
    private readonly beforeName: string;

    public constructor(
        request: HttpRequest,
        parameterNames: Pick<PaginationParameterNames, "size" | "after" | "before">,
        options: PageLinkOptions = {}
    )
    {
        this.linkBuilder = new PageLinkBuilder(
            request,
            [parameterNames.size, parameterNames.after, parameterNames.before],
            options
        );
        this.afterName = parameterNames.after;
        this.beforeName = parameterNames.before;
    }

    /** The link to the page after `cursor`. */
    public nextUrl(cursor: Cursor): string
    {
        return this.linkBuilder.url({ [this.afterName]: cursor, [this.beforeName]: [] });
    }

    /** The link to the page before `cursor`. */
    public previousUrl(cursor: Cursor): string
    {
        return this.linkBuilder.url({ [this.beforeName]: cursor, [this.afterName]: [] });
    }

    /** Both links of a page — `null` where its cursor is null, since the walk ends there. */
    public linksFor(cursors: { readonly nextCursor: Cursor | null; readonly previousCursor: Cursor | null }): KeysetPageLinks
    {
        return {
            next: cursors.nextCursor === null ? null : this.nextUrl(cursors.nextCursor),
            previous: cursors.previousCursor === null ? null : this.previousUrl(cursors.previousCursor),
        };
    }
}
