import type { Cursor } from "@voltis/modules/Database/Query/Execution/Types/Cursor";
import type { CursorProtection } from "@voltis/modules/Database/Types/CursorProtection";

/** What `paginate()` takes: the page size and at most one cursor to walk from. */
export type PaginateOptions = {
    /** Rows per page; a positive safe integer. */
    readonly size: number;

    /** Walk forward from this cursor — a page's `nextCursor`. */
    readonly after?: Cursor;

    /** Walk backward from this cursor — a page's `previousCursor`. */
    readonly before?: Cursor;

    /** How the page's cursors are protected. Omitted ≡ `database.pagination.cursor`. */
    readonly cursor?: CursorProtection;

    /**
     * The application's binding beyond the query — a tenant id, a user
     * id — for an endpoint where one query serves different callers: it
     * rides the cursor's fingerprint (and the AAD of a protected
     * token), so a cursor minted under one scope is invalid under any
     * other. A non-empty string.
     */
    readonly scope?: string;
};
