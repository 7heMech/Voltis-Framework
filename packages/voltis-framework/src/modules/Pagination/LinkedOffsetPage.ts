import { PageInvariantError } from "@voltis/modules/Pagination/Errors/PageInvariantError";
import { PaginationOptionError } from "@voltis/modules/Pagination/Errors/PaginationOptionError";
import { PageFieldGuards } from "@voltis/modules/Pagination/Internal/PageFieldGuards";
import type { OffsetPageUrlBuilder } from "@voltis/modules/Pagination/Links/OffsetPageUrlBuilder";
import type { OffsetPageLinks } from "@voltis/modules/Pagination/Links/Types/OffsetPageLinks";
import { OffsetPage } from "@voltis/modules/Pagination/OffsetPage";
import type { OffsetPageFields } from "@voltis/modules/Pagination/OffsetPage";
import type { LinkedOffsetPageEnvelope } from "@voltis/modules/Pagination/Types/OffsetPageEnvelope";

/**
 * A numbered page that also carries first / previous / next / last
 * links and can name the URL of any page number — `url(n)` for one
 * page control, `urlRange(start, end)` for a window of them —
 * serialised as `{ data, meta, links }`.
 *
 * The links are derived from the page's own facts by the URL builder it
 * is built with: `first` always exists, `previous` and `next` follow
 * `hasPrevious` / `hasNext`, and `last` is `null` exactly when
 * `lastPage` is. `through()` keeps the builder, so a mapped page links
 * identically.
 *
 * The builder is held in an ES private field (`#urlBuilder`) rather
 * than a TypeScript `private` one, deliberately. A TypeScript private
 * field is an ordinary enumerable own property, and every walker that
 * ignores `toJSON()` — `response.xml()`, inspectors, deep equality —
 * would recurse through the builder into the request it links from. A
 * `#field` is invisible to `Object.keys`, spread and serialisation by
 * language rule, so the page retains its request without ever exposing
 * it; XML goes through `response.xml(page.toJSON())`.
 */
export class LinkedOffsetPage<Row> extends OffsetPage<Row>
{
    // Private ES field
    readonly #urlBuilder: OffsetPageUrlBuilder;

    public readonly links: OffsetPageLinks;

    public constructor(fields: OffsetPageFields<Row>, urlBuilder: OffsetPageUrlBuilder)
    {
        super(fields);

        // The page class admits a window ending exactly at the
        // safe-integer ceiling; the next page's number would then lie
        // past it, and a link to a number that cannot be represented
        // would be a lie.
        if (this.hasNext && Number.isSafeInteger(this.page + 1) === false)
        {
            throw new PageInvariantError(
                `page ${this.page} reports a next page, but page ${this.page} + 1 lies past the safe-integer ceiling and cannot be linked`
            );
        }

        this.#urlBuilder = urlBuilder;
        this.links = urlBuilder.linksFor(this);
    }

    /**
     * The URL of page `page` — any positive whole number, never clamped
     * to `lastPage`: a page number is judged when it is asked for, not
     * when it is linked.
     */
    public url(page: number): string
    {
        return this.#urlBuilder.url(page);
    }

    /**
     * The URLs of every page from `start` to `end` inclusive, in order —
     * a window of page controls. Both are positive whole numbers with
     * `start` at most `end`; neither is clamped to `lastPage`.
     */
    public urlRange(start: number, end: number): readonly { readonly page: number; readonly url: string }[]
    {
        LinkedOffsetPage.requirePageNumber(start, "start");
        LinkedOffsetPage.requirePageNumber(end, "end");

        if (start > end)
        {
            throw new PaginationOptionError("start", `must not exceed end — received ${start} with end ${end}.`);
        }

        const pageUrls: { readonly page: number; readonly url: string }[] = [];

        for (let page = start; page <= end; page++)
        {
            pageUrls.push({ page, url: this.url(page) });
        }

        return pageUrls;
    }

    public override through<Mapped>(mapper: (item: Row, index: number) => Mapped): LinkedOffsetPage<Mapped>
    {
        return new LinkedOffsetPage<Mapped>(
            this.fieldsWith(this.items.map((item, index) => mapper(item, index))),
            this.#urlBuilder
        );
    }

    public override toJSON(): LinkedOffsetPageEnvelope<Row>
    {
        return { ...super.toJSON(), links: this.links };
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
