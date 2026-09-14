import { PageFieldGuards } from "@voltis/modules/Pagination/Internal/PageFieldGuards";
import { PageInvariantError } from "@voltis/modules/Pagination/Errors/PageInvariantError";
import type { OffsetPageEnvelope } from "@voltis/modules/Pagination/Types/OffsetPageEnvelope";

/**
 * What a numbered page is built from. `hasNext` is an INPUT — the
 * paginator's one-row over-fetch answers it, and the optional `total`
 * is a second statement run at a second moment, so the two may
 * legitimately disagree under concurrent writes and the class never
 * corrects one from the other. `total` is `null` when no count was
 * asked for.
 */
export type OffsetPageFields<Row> = {
    readonly items: readonly Row[];
    /** 1-based. */
    readonly page: number;
    readonly size: number;
    readonly hasNext: boolean;
    readonly total: number | null;
};

/**
 * One numbered page — the offset form for a UI that needs "page 7 of
 * 40". Beyond the fields it is built from, everything is derived:
 * `hasPrevious` from the page number, `lastPage` from `total` (null
 * when no count was asked for; never below 1, since an empty set still
 * has a first page), and `from` / `to` — the 1-based positions of the
 * first and last row on the page — null on an empty page.
 *
 * A page is an immutable value. `through()` maps the rows into a new
 * page with identical meta; `toJSON()` is what `JSON.stringify` — and
 * so `response.json(page)` — serialises: the `{ data, meta }` envelope,
 * never the class's own fields.
 */
export class OffsetPage<Row>
{
    public readonly items: readonly Row[];
    public readonly page: number;
    public readonly size: number;
    public readonly hasNext: boolean;
    public readonly hasPrevious: boolean;
    public readonly total: number | null;
    public readonly lastPage: number | null;
    public readonly from: number | null;
    public readonly to: number | null;

    public constructor(fields: OffsetPageFields<Row>)
    {
        PageFieldGuards.requireItems(fields.items);
        PageFieldGuards.requirePositiveSafeInteger(fields.page, "page");
        PageFieldGuards.requirePositiveSafeInteger(fields.size, "size");
        PageFieldGuards.requireBoolean(fields.hasNext, "hasNext");
        PageFieldGuards.requireNonNegativeSafeIntegerOrNull(fields.total, "total");
        PageFieldGuards.requireCapacity(fields.items.length, fields.size);

        // `from` and `to` sit inside the window `[(page - 1) * size + 1,
        // page * size]`; both are honest numbers only while the window's
        // END is a safe integer.
        if (Number.isSafeInteger(fields.page * fields.size) === false)
        {
            throw new PageInvariantError(
                `page ${fields.page} at size ${fields.size} lies past the safe-integer ceiling — from and to could not be computed honestly`
            );
        }

        this.items = fields.items;
        this.page = fields.page;
        this.size = fields.size;
        this.hasNext = fields.hasNext;
        this.total = fields.total;
        this.hasPrevious = fields.page > 1;
        this.lastPage = fields.total === null ? null : Math.max(1, Math.ceil(fields.total / fields.size));
        this.from = fields.items.length === 0 ? null : (fields.page - 1) * fields.size + 1;
        this.to = this.from === null ? null : this.from + fields.items.length - 1;
    }

    /** The rows on this page — at most `size`, fewer on the last page. */
    public get count(): number
    {
        return this.items.length;
    }

    public isEmpty(): boolean
    {
        return this.items.length === 0;
    }

    /**
     * The same page over mapped rows — a resource shape, a projection —
     * with identical number, size, flags and total. Synchronous: an
     * async mapper yields promises as items, exactly as
     * `Array.prototype.map` would.
     */
    public through<Mapped>(mapper: (item: Row, index: number) => Mapped): OffsetPage<Mapped>
    {
        return new OffsetPage<Mapped>(this.fieldsWith(this.items.map((item, index) => mapper(item, index))));
    }

    public toJSON(): OffsetPageEnvelope<Row>
    {
        return {
            data: this.items,
            meta: {
                page: this.page,
                size: this.size,
                count: this.count,
                total: this.total,
                lastPage: this.lastPage,
                from: this.from,
                to: this.to,
                hasNext: this.hasNext,
                hasPrevious: this.hasPrevious,
            },
        };
    }

    /** This page's meta over other rows — what `through()` builds from. */
    protected fieldsWith<Mapped>(items: readonly Mapped[]): OffsetPageFields<Mapped>
    {
        return { items, page: this.page, size: this.size, hasNext: this.hasNext, total: this.total };
    }
}
