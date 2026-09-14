import { LinkedOffsetPage } from "@voltis/modules/Pagination/LinkedOffsetPage";
import type { OffsetPageUrlBuilder } from "@voltis/modules/Pagination/Links/OffsetPageUrlBuilder";
import type { OffsetPage } from "@voltis/modules/Pagination/OffsetPage";
import type { PaginationParameterNames } from "@voltis/modules/Pagination/Types/PaginationParameterNames";

/** What an `OffsetPageRequest` is built from — the values a request resolved to. */
export type OffsetPageRequestFields = {
    /** 1-based. */
    readonly page: number;
    readonly size: number;
    readonly withTotal: boolean;
    readonly parameters: Pick<PaginationParameterNames, "page" | "size">;
};

/**
 * A numbered page as a request asked for it: the page number, the size
 * and whether the whole set is to be counted — with the parameter names
 * it was read under, so the links are written the way the page was read.
 *
 * It is the seam between reading a request and running a query.
 * Whoever runs the page maps `page`, `size` and `withTotal` onto its
 * own options, builds the `OffsetPage`, and hands it to `withLinks()`
 * to be linked. The URL builder sits in an ES private field so
 * serialising or inspecting this object can never reach the request
 * behind it.
 */
export class OffsetPageRequest
{
    readonly #urlBuilder: OffsetPageUrlBuilder;

    public readonly page: number;
    public readonly size: number;
    public readonly withTotal: boolean;
    public readonly parameters: Pick<PaginationParameterNames, "page" | "size">;

    public constructor(fields: OffsetPageRequestFields, urlBuilder: OffsetPageUrlBuilder)
    {
        this.#urlBuilder = urlBuilder;
        this.page = fields.page;
        this.size = fields.size;
        this.withTotal = fields.withTotal;
        this.parameters = fields.parameters;
    }

    /** The page as a `LinkedOffsetPage`: the same rows and facts, plus first / previous / next / last and `url(n)` from this request. */
    public withLinks<Row>(page: OffsetPage<Row>): LinkedOffsetPage<Row>
    {
        return new LinkedOffsetPage<Row>(
            { items: page.items, page: page.page, size: page.size, hasNext: page.hasNext, total: page.total },
            this.#urlBuilder
        );
    }
}
