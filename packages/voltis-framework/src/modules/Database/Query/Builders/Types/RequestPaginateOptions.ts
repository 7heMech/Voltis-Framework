import type { CursorProtection } from "@voltis/modules/Pagination/Enums/CursorProtection";
import type { KeysetPageRequestOptions } from "@voltis/modules/Pagination/Request/Types/KeysetPageRequestOptions";

/**
 * What `paginate(request, …)` takes beside the request: everything the
 * page reader takes (the per-call default size and ceiling, the
 * parameter names, the link options), plus the two options that belong
 * to the walk itself — the cursor protection and the scope — which the
 * request never decides.
 */
export type RequestPaginateOptions = KeysetPageRequestOptions & {
    /** How the page's cursors are protected. Omitted ≡ `pagination.cursor`. */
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
