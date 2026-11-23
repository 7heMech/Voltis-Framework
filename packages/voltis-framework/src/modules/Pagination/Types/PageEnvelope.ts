import type { KeysetPageLinks } from "@voltis/modules/Pagination/Links/Types/KeysetPageLinks";
import type { Cursor } from "@voltis/modules/Pagination/Types/Cursor";

/**
 * The server's types of a keyset page, exported from
 * `voltis/pagination`. The browser's code cannot import them: its copy,
 * under the same names, is `Client/Types/PageEnvelope.ts`, and
 * `Client/tests/Unit/PaginationEnvelopesAgree.test.ts` fails when the
 * two differ, so a change here is made there too.
 */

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

/**
 * What `LinkedPage.toJSON()` hands to `JSON.stringify` — the keyset
 * envelope plus the links continuing the walk. `links.next` and
 * `links.previous` are `null` where the walk ends, never missing keys.
 */
export type LinkedPageEnvelope<Row> = {
    readonly data: readonly Row[];
    readonly meta: PageMeta;
    readonly links: KeysetPageLinks;
};
