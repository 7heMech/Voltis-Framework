import type { Cursor } from "@voltis/modules/Database/Query/Execution/Types/Cursor";

/**
 * One keyset page. `hasNext` / `hasPrevious` say whether rows exist
 * beyond this page in each direction, and `nextCursor` /
 * `previousCursor` are the cursors to continue from — with the
 * invariant `nextCursor !== null ⇔ hasNext` and `previousCursor !==
 * null ⇔ hasPrevious`, so absence never encodes anything but the end
 * of the walk.
 *
 * The direction WALKED is observed: the page is fetched one row over
 * size. The direction ARRIVED FROM is inferred from the cursor the
 * caller presented — a token means the page it was minted on existed
 * — so the first forward page has `hasPrevious: false`. A page that
 * comes back EMPTY through a cursor (the rows beyond it vanished
 * between requests) still honours the invariant: its cursor back is
 * an inclusive one, re-fetching from the boundary row itself.
 */
export type Page<Row> = {
    readonly items: readonly Row[];
    readonly hasNext: boolean;
    readonly hasPrevious: boolean;
    readonly nextCursor: Cursor | null;
    readonly previousCursor: Cursor | null;
};
