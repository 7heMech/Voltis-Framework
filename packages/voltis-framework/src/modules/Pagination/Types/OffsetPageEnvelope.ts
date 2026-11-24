import type { OffsetPageLinks } from "@voltis/modules/Pagination/Links/Types/OffsetPageLinks";

/**
 * The server's types of a numbered page, exported from
 * `voltis/pagination`. The browser's code cannot import them: its copy,
 * under the same names, is `Client/Types/OffsetPageEnvelope.ts`, and
 * `Client/tests/Unit/PaginationEnvelopesAgree.test.ts` fails when the
 * two differ, so a change here is made there too.
 */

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

/**
 * What `LinkedOffsetPage.toJSON()` hands to `JSON.stringify` — the
 * numbered envelope plus the navigation links. `links.first` is always
 * a URL; `previous`, `next` and `last` are `null` where there is no such
 * page or no total, never missing keys.
 */
export type LinkedOffsetPageEnvelope<Row> = {
    readonly data: readonly Row[];
    readonly meta: OffsetPageMeta;
    readonly links: OffsetPageLinks;
};
