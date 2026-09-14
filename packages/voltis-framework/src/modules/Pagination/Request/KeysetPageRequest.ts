import { LinkedPage } from "@voltis/modules/Pagination/LinkedPage";
import type { KeysetPageUrlBuilder } from "@voltis/modules/Pagination/Links/KeysetPageUrlBuilder";
import type { Page } from "@voltis/modules/Pagination/Page";
import type { Cursor } from "@voltis/modules/Pagination/Types/Cursor";
import type { PaginationParameterNames } from "@voltis/modules/Pagination/Types/PaginationParameterNames";

/** What a `KeysetPageRequest` is built from — the values a request resolved to. */
export type KeysetPageRequestFields = {
    readonly size: number;
    readonly after: Cursor | null;
    readonly before: Cursor | null;
    readonly parameters: Pick<PaginationParameterNames, "size" | "after" | "before">;
};

/**
 * A keyset page as a request asked for it: the size, and at most one
 * cursor to walk from — `after` a page's next cursor, or `before` its
 * previous one — with the parameter names it was read under, so the
 * links are written the way the page was read.
 *
 * It is the seam between reading a request and running a query.
 * Whoever runs the page maps `size`, `after` and `before` onto its own
 * options, builds the `Page`, and hands it to `withLinks()` to be
 * linked. The URL builder sits in an ES private field so serialising
 * or inspecting this object can never reach the request behind it.
 */
export class KeysetPageRequest
{
    readonly #urlBuilder: KeysetPageUrlBuilder;

    public readonly size: number;
    public readonly after: Cursor | null;
    public readonly before: Cursor | null;
    public readonly parameters: Pick<PaginationParameterNames, "size" | "after" | "before">;

    public constructor(fields: KeysetPageRequestFields, urlBuilder: KeysetPageUrlBuilder)
    {
        this.#urlBuilder = urlBuilder;
        this.size = fields.size;
        this.after = fields.after;
        this.before = fields.before;
        this.parameters = fields.parameters;
    }

    /** The page as a `LinkedPage`: the same rows, size and cursors, plus the links continuing the walk from this request. */
    public withLinks<Row>(page: Page<Row>): LinkedPage<Row>
    {
        return new LinkedPage<Row>(
            { items: page.items, size: page.size, nextCursor: page.nextCursor, previousCursor: page.previousCursor },
            this.#urlBuilder.linksFor(page)
        );
    }
}
