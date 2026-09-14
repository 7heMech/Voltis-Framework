import type { Cursor } from "@voltis/modules/Pagination/Types/Cursor";

/** The facts about a keyset page that travel beside its rows. */
export type PageMeta = {
    readonly size: number;
    readonly count: number;
    readonly hasNext: boolean;
    readonly hasPrevious: boolean;
    readonly nextCursor: Cursor | null;
    readonly previousCursor: Cursor | null;
};

/**
 * What `Page.toJSON()` hands to `JSON.stringify` — the wire shape of a
 * keyset page. Every `meta` key is always present; an absent cursor is
 * `null`, never a missing key, so a client can rely on the shape.
 */
export type PageEnvelope<Row> = {
    readonly data: readonly Row[];
    readonly meta: PageMeta;
};
