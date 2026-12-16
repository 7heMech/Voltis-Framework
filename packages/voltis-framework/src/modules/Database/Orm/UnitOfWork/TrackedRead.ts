import { TransactionSettledError } from "#voltis/modules/Database/Errors/TransactionSettledError";
import { UnitOfWorkUnavailableError } from "#voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { TableConnection } from "#voltis/modules/Database/Orm/Internal/TableConnection";
import type { RepositoryReadOperation } from "#voltis/modules/Database/Orm/Types/RepositoryReadOperation";
import type { UnitOfWorkState } from "#voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import type { TableDefinition } from "#voltis/modules/Database/Schema/TableDefinition";
import { TransactionScope } from "#voltis/modules/Database/Transactions/TransactionScope";
import type { TransactionSession } from "#voltis/modules/Database/Transactions/TransactionSession";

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
 * statement's rows are back. So are rows read inside a transaction that
 * has begun to settle by then (`liveStateFor()`).
 */
export class TrackedRead
{
    public static readonly displayName: string = "TrackedRead";

    private static readonly NO_SESSIONS: ReadonlyMap<string, TransactionSession> = new Map();

    private readonly operation: RepositoryReadOperation;

    // `null` for a read outside any request scope.
    private readonly state: UnitOfWorkState | null;

    // The transactions the calling code ran in when the read began, by
    // connection name, still open then: the ones its statements join.
    private readonly joinedSessions: ReadonlyMap<string, TransactionSession>;

    public constructor(operation: RepositoryReadOperation, state: UnitOfWorkState | null)
    {
        this.operation = operation;
        this.state = state;
        this.joinedSessions = state === null ? TrackedRead.NO_SESSIONS : TrackedRead.unsettledSessionsOfCaller();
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

    /**
     * {@link liveState}, for rows read from `table`'s connection, refused
     * with `TransactionSettledError` (`tracked read`) when the read began
     * inside a transaction on that connection that has since begun to
     * settle: the statement ran inside it, so the rows show what it
     * changed, which a rollback undoes, and tracked they would be handed
     * out and written back. A read that began after the transaction
     * settled ran pooled, and is not refused.
     */
    public liveStateFor(table: TableDefinition): UnitOfWorkState | null
    {
        const liveState = this.liveState();

        if (this.joinedSessions.size === 0)
        {
            return liveState;
        }

        const joinedSession = this.joinedSessions.get(TableConnection.nameOf(table));
        const settledOutcome = joinedSession?.settledOutcome ?? null;

        if (joinedSession !== undefined && settledOutcome !== null)
        {
            throw new TransactionSettledError(joinedSession.connectionName, settledOutcome, "tracked read");
        }

        return liveState;
    }

    private static unsettledSessionsOfCaller(): ReadonlyMap<string, TransactionSession>
    {
        const callerSessions = TransactionScope.currentMap();

        if (callerSessions.size === 0)
        {
            return TrackedRead.NO_SESSIONS;
        }

        const openSessions = new Map<string, TransactionSession>();

        for (const [connectionName, session] of callerSessions)
        {
            if (session.isSettled === false)
            {
                openSessions.set(connectionName, session);
            }
        }

        return openSessions;
    }
}
