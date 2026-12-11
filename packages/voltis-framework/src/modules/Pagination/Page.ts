import { PageFieldGuards } from "#voltis/modules/Pagination/Internal/PageFieldGuards";
import type { Cursor } from "#voltis/modules/Pagination/Types/Cursor";
import type { PageEnvelope } from "#voltis/modules/Pagination/Types/PageEnvelope";

/**
 * What a keyset page is built from. The flags are DERIVED from the
 * cursors — `nextCursor !== null ⇔ hasNext`, `previousCursor !== null
 * ⇔ hasPrevious` — so the invariant holds by construction and cannot
 * be violated.
 */
export type PageFields<Row> = {
    readonly items: readonly Row[];
    readonly size: number;
    readonly nextCursor: Cursor | null;
    readonly previousCursor: Cursor | null;
};

/**
 * One keyset page: the rows, the size that was asked for, and the
 * cursors to continue from either end. `hasNext` / `hasPrevious` say
 * whether rows exist beyond this page in each direction and are
 * derived from the cursors, so absence never encodes anything but the
 * end of the walk.
 *
 * The direction WALKED is observed: the query paginator fetches one
 * row over `size`. The direction ARRIVED FROM is inferred from the
 * cursor the caller presented — a token means the page it was minted
 * on existed — so the first forward page has no previous cursor. A
 * page that comes back EMPTY through a cursor (the rows beyond it
 * vanished between requests) still carries a cursor back: an
 * inclusive one, re-fetching from the boundary row itself.
 *
 * A page is an immutable value. `through()` maps the rows into a new
 * page with identical meta; `toJSON()` is what `JSON.stringify` — and
 * so `response.json(page)` — serialises: the `{ data, meta }` envelope,
 * never the class's own fields.
 */
export class Page<Row>
{
    public readonly items: readonly Row[];
    public readonly size: number;
    public readonly hasNext: boolean;
    public readonly hasPrevious: boolean;
    public readonly nextCursor: Cursor | null;
    public readonly previousCursor: Cursor | null;

    public constructor(fields: PageFields<Row>)
    {
        PageFieldGuards.requireItems(fields.items);
        PageFieldGuards.requirePositiveSafeInteger(fields.size, "size");
        PageFieldGuards.requireCursorOrNull(fields.nextCursor, "nextCursor");
        PageFieldGuards.requireCursorOrNull(fields.previousCursor, "previousCursor");
        PageFieldGuards.requireCapacity(fields.items.length, fields.size);

        this.items = fields.items;
        this.size = fields.size;
        this.nextCursor = fields.nextCursor;
        this.previousCursor = fields.previousCursor;
        this.hasNext = fields.nextCursor !== null;
        this.hasPrevious = fields.previousCursor !== null;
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
     * with identical size and cursors. Synchronous: an async mapper
     * yields promises as items, exactly as `Array.prototype.map` would.
     */
    public through<Mapped>(mapper: (item: Row, index: number) => Mapped): Page<Mapped>
    {
        return new Page<Mapped>(this.fieldsWith(this.items.map((item, index) => mapper(item, index))));
    }

    public toJSON(): PageEnvelope<Row>
    {
        return {
            data: this.items,
            meta: {
                size: this.size,
                count: this.count,
                hasNext: this.hasNext,
                hasPrevious: this.hasPrevious,
                nextCursor: this.nextCursor,
                previousCursor: this.previousCursor,
            },
        };
    }

    /** This page's meta over other rows — what `through()` builds from. */
    protected fieldsWith<Mapped>(items: readonly Mapped[]): PageFields<Mapped>
    {
        return { items, size: this.size, nextCursor: this.nextCursor, previousCursor: this.previousCursor };
    }
}
