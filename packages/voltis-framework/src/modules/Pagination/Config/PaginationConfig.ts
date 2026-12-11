import type { CursorProtection } from "#voltis/modules/Pagination/Enums/CursorProtection";

/**
 * Type definitions for `config/pagination.ts` in userland: the
 * protection keyset cursors are minted with by default, the page-size
 * default and ceiling for paged requests, and the widest window of
 * page links one call builds. Every key is required — a value outside
 * its domain is refused by `PaginationConfigValidator` as
 * `PaginationConfigInvalidError`, naming the key path.
 */
export type PaginationConfigShape = {
    /**
     * How keyset cursors are protected on their way through the client
     * — see `CursorProtection`. `paginate({ cursor })` overrides it per
     * call.
     */
    readonly cursor: CursorProtection;

    /**
     * Rows per page when a request names no size parameter. A positive
     * whole number no greater than `maxSize`.
     */
    readonly defaultSize: number;

    /**
     * The most a request may ask for in its size parameter — an
     * INCLUSIVE ceiling, applied per request: a larger value is refused,
     * never clamped. A positive whole number.
     */
    readonly maxSize: number;

    /**
     * The widest window of page links `urlRange()` builds in one call —
     * an INCLUSIVE ceiling on the pages from `start` to `end`: a wider
     * window is refused, never trimmed. A positive whole number. The
     * `lastPage` a request reaches grows with the table and shrinks with
     * the size parameter the client sends, so a window spanning every
     * page is the client's to widen; the ceiling bounds it to what a
     * page control can show. `paginateByOffset(request, { maxLinkWindow })`
     * overrides it per call, and `null` there lifts it for that page.
     */
    readonly maxLinkWindow: number;
};
