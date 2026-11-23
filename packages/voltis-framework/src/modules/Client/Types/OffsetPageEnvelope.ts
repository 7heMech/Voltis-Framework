/**
 * The browser's copy of a numbered page's types.
 *
 * This file is for the browser: a page's scripts import these types
 * from `voltis/client`. It is not the server's. The server's own types
 * are in `Pagination/Types/OffsetPageEnvelope.ts`, exported from
 * `voltis/pagination`, which the browser's code cannot import. So the
 * same shapes are declared again here, under the same names, as the
 * JSON a route sends.
 *
 * `Client/tests/Unit/PaginationEnvelopesAgree.test.ts` fails when the
 * two sets differ, so a change to one is made to both.
 */

/**
 * What a numbered page says about itself. `total` and `lastPage` are
 * `null` when the route asked for no count, and `from` and `to` when
 * the page holds no rows.
 */
export type OffsetPageMeta = {
    readonly page: number;
    readonly size: number;
    readonly count: number;
    readonly total: number | null;
    readonly lastPage: number | null;
    readonly from: number | null;
    readonly to: number | null;
    readonly hasNext: boolean;
    readonly hasPrevious: boolean;
};

/** The addresses for numbered navigation. `last` is `null` when the page carries no total. */
export type OffsetPageLinks = {
    readonly first: string;
    readonly previous: string | null;
    readonly next: string | null;
    readonly last: string | null;
};

/** A numbered page as a route sends it, when it returns the page `paginateByOffset()` gave it. */
export type OffsetPageEnvelope<Row> = {
    readonly data: readonly Row[];
    readonly meta: OffsetPageMeta;
};

/** A numbered page whose route linked it, so it also names the pages around it. */
export type LinkedOffsetPageEnvelope<Row> = {
    readonly data: readonly Row[];
    readonly meta: OffsetPageMeta;
    readonly links: OffsetPageLinks;
};
