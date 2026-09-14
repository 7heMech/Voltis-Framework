import { PageFieldGuards } from "@voltis/modules/Pagination/Internal/PageFieldGuards";
import type { KeysetPageLinks } from "@voltis/modules/Pagination/Links/Types/KeysetPageLinks";
import { Page } from "@voltis/modules/Pagination/Page";
import type { PageFields } from "@voltis/modules/Pagination/Page";
import type { LinkedPageEnvelope } from "@voltis/modules/Pagination/Types/PageEnvelope";

/**
 * A keyset page that also carries the absolute URLs continuing the walk
 * from either end, serialised as `{ data, meta, links }`.
 *
 * A link exists exactly when its cursor does — `links.next` beside
 * `nextCursor`, `links.previous` beside `previousCursor` — so a client
 * following `links.next` until it is `null` walks the whole set without
 * building a URL itself. `through()` keeps the links: mapping the rows
 * changes nothing about where the walk continues.
 */
export class LinkedPage<Row> extends Page<Row>
{
    public readonly links: KeysetPageLinks;

    public constructor(fields: PageFields<Row>, links: KeysetPageLinks)
    {
        super(fields);

        PageFieldGuards.requireLinks(links);
        PageFieldGuards.requireLinkForCursor(links.next, this.nextCursor, "links.next", "nextCursor");
        PageFieldGuards.requireLinkForCursor(links.previous, this.previousCursor, "links.previous", "previousCursor");

        this.links = { next: links.next, previous: links.previous };
    }

    public override through<Mapped>(mapper: (item: Row, index: number) => Mapped): LinkedPage<Mapped>
    {
        return new LinkedPage<Mapped>(this.fieldsWith(this.items.map((item, index) => mapper(item, index))), this.links);
    }

    public override toJSON(): LinkedPageEnvelope<Row>
    {
        return { ...super.toJSON(), links: this.links };
    }
}
