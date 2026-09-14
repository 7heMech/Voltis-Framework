import { PaginationError } from "@voltis/modules/Pagination/Errors/PaginationError";

/**
 * Thrown by a page class's constructor when the fields it was given
 * cannot form a valid page — a size that is not a positive whole
 * number, more items than the size allows, a cursor that is not a
 * string. The page classes derive every fact they can (a flag from its
 * cursor, `hasPrevious` from the page number), so this error covers
 * only what cannot be derived away.
 *
 * It is a programming error at the construction site — the query
 * paginator, or userland building a page of its own — never a client
 * error: nothing a client sends reaches a page constructor unjudged.
 */
export class PageInvariantError extends PaginationError
{
    public static override readonly displayName: string = "PageInvariantError";

    public override readonly code = "pagination-page-invariant" as const;

    public constructor(problem: string, options?: { cause?: unknown })
    {
        super(`A page cannot be built: ${problem}`, options);
        this.name = "PageInvariantError";
    }
}
