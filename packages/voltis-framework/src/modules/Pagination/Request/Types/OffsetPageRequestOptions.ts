import type { PageLinkOptions } from "@voltis/modules/Pagination/Links/Types/PageLinkOptions";
import type { PaginationParameterNames } from "@voltis/modules/Pagination/Types/PaginationParameterNames";

/**
 * What reading a numbered page from a request takes at the call. Every
 * option is judged where it is received and refused with
 * `PaginationOptionError` naming it — an option is the developer's, so
 * a bad one is never a client error.
 */
export type OffsetPageRequestOptions = {
    /**
     * Rows per page when the request names no size — a default the
     * request's own size parameter beats, never a fixed page size; the
     * `defaultSize` setting when omitted. A positive whole number no
     * greater than `maxSize`.
     */
    readonly defaultSize?: number;

    /**
     * The most a request may ask for in its size parameter, inclusive —
     * the `maxSize` setting when omitted. A larger value is a 422.
     */
    readonly maxSize?: number;

    /** Whether the whole set is counted for `total` and `lastPage`. Omitted ≡ `false`. */
    readonly withTotal?: boolean;

    /**
     * The widest window of page links `urlRange()` builds for this page,
     * inclusive, in pages — the `maxLinkWindow` setting when omitted. A
     * positive whole number, or `null` to lift the ceiling: an opt-out
     * written at the call, where a reviewer can see it, never an
     * app-wide default.
     */
    readonly maxLinkWindow?: number | null;

    /**
     * The query parameter names to read, and to write links with — for
     * a page that shares a URL with another paginator. Each name is a
     * non-empty string, distinct from the other, and never
     * `__proto__`, `constructor` or `prototype`.
     */
    readonly parameters?: Partial<Pick<PaginationParameterNames, "page" | "size">>;

    /** How the page's links are shaped beyond the page parameters. */
    readonly links?: PageLinkOptions;
};
