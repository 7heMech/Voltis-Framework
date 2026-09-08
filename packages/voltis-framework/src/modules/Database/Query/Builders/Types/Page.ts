import type { Cursor } from "@voltis/modules/Database/Query/Execution/Types/Cursor";

/**
 * One keyset page. `hasMore` says whether rows exist beyond this page
 * in the direction walked; `nextCursor` and `previousCursor` are the
 * cursors to continue from, `null` at the respective end of the walk —
 * absence never encodes anything else.
 */
export type Page<Row> = {
    readonly items: readonly Row[];
    readonly hasMore: boolean;
    readonly nextCursor: Cursor | null;
    readonly previousCursor: Cursor | null;
};
