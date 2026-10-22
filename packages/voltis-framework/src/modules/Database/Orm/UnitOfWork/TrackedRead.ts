import { UnitOfWorkUnavailableError } from "@voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import type { RepositoryReadOperation } from "@voltis/modules/Database/Orm/Types/RepositoryReadOperation";
import type { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";

/**
 * One tracked read — a repository read, or an upsert — and the request
 * scope's unit of work it tracks what it loads into. The engine begins
 * it before the read sends any SQL (`UnitOfWorkEngine.beginRead()`),
 * resolving the calling code's scope once, so a read that starts after
 * its scope has ended is refused before it sends anything, and one
 * outside any scope tracks nothing.
 *
 * Every step that tracks rows asks the read for its state, so nothing
 * tracks without one, and each ask refuses once the scope has ended: a
 * read whose scope ends while a statement runs is refused when that
 * statement's rows are back.
 */
export class TrackedRead
{
    public static readonly displayName: string = "TrackedRead";

    private readonly operation: RepositoryReadOperation;

    // `null` for a read outside any request scope.
    private readonly state: UnitOfWorkState | null;

    public constructor(operation: RepositoryReadOperation, state: UnitOfWorkState | null)
    {
        this.operation = operation;
        this.state = state;
    }

    /**
     * The state to track rows into, or `null` outside any request scope,
     * where rows are handed out untracked. Refused with
     * `UnitOfWorkUnavailableError` (`scope-ended`), naming the read, once
     * the scope the read began in has ended.
     */
    public liveState(): UnitOfWorkState | null
    {
        if (this.state !== null && this.state.isEnded)
        {
            throw new UnitOfWorkUnavailableError("scope-ended", this.operation);
        }

        return this.state;
    }
}
