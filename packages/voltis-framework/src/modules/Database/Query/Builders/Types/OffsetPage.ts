/** One offset page — `hasNext` from the one-row over-fetch, `hasPrevious` from the page number; `total` is counted only when asked for and is `null` otherwise. */
export type OffsetPage<Row> = {
    readonly items: readonly Row[];
    readonly page: number;
    readonly size: number;
    readonly hasNext: boolean;
    readonly hasPrevious: boolean;
    readonly total: number | null;
};
