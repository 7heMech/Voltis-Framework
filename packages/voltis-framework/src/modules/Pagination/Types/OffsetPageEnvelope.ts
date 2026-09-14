/** The facts about a numbered page that travel beside its rows. */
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

/**
 * What `OffsetPage.toJSON()` hands to `JSON.stringify` — the wire shape
 * of a numbered page. Every `meta` key is always present; `total` and
 * `lastPage` are `null` when no count was asked for, and `from` / `to`
 * are `null` on an empty page — stated absences, never missing keys.
 */
export type OffsetPageEnvelope<Row> = {
    readonly data: readonly Row[];
    readonly meta: OffsetPageMeta;
};
