/**
 * The browser's copy of a keyset page's types.
 *
 * This file is for the browser: a page's scripts import these types
 * from `voltis/client`. It is not the server's. The server's own types
 * are in `Pagination/Types/PageEnvelope.ts`, exported from
 * `voltis/pagination`, which the browser's code cannot import. So the
 * same shapes are declared again here, under the same names, as the
 * JSON a route sends.
 *
 * `Client/tests/Unit/PaginationEnvelopesAgree.test.ts` fails when the
 * two sets differ, so a change to one is made to both.
 */

/**
 * What a page of a keyset walk says about itself. A cursor is text
 * here, the text to send back as the next request's `after` or
 * `before`: the server's brand on it does not cross the wire.
 */
export type PageMeta = {
    readonly size: number;
    readonly count: number;
    readonly hasNext: boolean;
    readonly hasPrevious: boolean;
    readonly nextCursor: string | null;
    readonly previousCursor: string | null;
};

/** The addresses of the pages either side, `null` where the walk ends. */
export type KeysetPageLinks = {
    readonly next: string | null;
    readonly previous: string | null;
};

/** A page of a keyset walk as a route sends it, when it returns the page `paginate()` gave it. */
export type PageEnvelope<Row> = {
    readonly data: readonly Row[];
    readonly meta: PageMeta;
};

/** A page whose route linked it, so it also names the pages either side. */
export type LinkedPageEnvelope<Row> = {
    readonly data: readonly Row[];
    readonly meta: PageMeta;
    readonly links: KeysetPageLinks;
};
