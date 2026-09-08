/** One offset page; `total` is counted only when asked for and is `null` otherwise. */
export type OffsetPage<Row> = {
    readonly items: readonly Row[];
    readonly page: number;
    readonly size: number;
    readonly hasMore: boolean;
    readonly total: number | null;
};
