/** What `paginateByOffset()` takes: a 1-based page number, the page size, and whether to count the whole set. */
export type OffsetPaginateOptions = {
    /** 1-based; a positive safe integer. */
    readonly page: number;

    /** Rows per page; a positive safe integer. */
    readonly size: number;

    /** Run the query's own `count()` for `total`. Omitted ≡ `false`, and `total` is `null`. */
    readonly withTotal?: boolean;
};
