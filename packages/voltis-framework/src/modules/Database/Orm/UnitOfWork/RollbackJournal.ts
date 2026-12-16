import type { UnitOfWorkState } from "#voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import type { TransactionSession } from "#voltis/modules/Database/Transactions/TransactionSession";

/**
 * How the unit of work undoes what it changed in memory on the strength
 * of a transaction's work, if a rollback later undoes that work: the
 * transaction's own rollback, a retried attempt's included, or the
 * rollback of a savepoint scope around the change. It undoes what a
 * commit inside a transaction applied to its objects, withdraws a
 * callback queued inside a transaction that no commit has taken yet,
 * and, when the transaction itself rolls back, lets go of the objects
 * first loaded inside it. Each undo `record()` takes is a rollback
 * listener on the transaction's session, registered from the scope of
 * the calling code, so it runs when that scope's work is undone — and
 * registered before the change it undoes is made, since a scope that
 * has already rolled back refuses the registration, and then nothing
 * is changed. One `recordForTransaction()` takes is the transaction's
 * own, which only the transaction's rollback runs.
 *
 * An undo runs while the request the scope belongs to lives, not only
 * while the scope does: a command called in-process that committed
 * inside its caller's transaction, and ended before that transaction
 * rolled back, has its changes undone, so the caller, which may read the
 * command's objects, never holds a key or a version the database does
 * not. Once the request has ended, no code may read the objects an undo
 * would restore, so it does nothing: a scope that is a request of its
 * own, as `runInScope()` opens, keeps what it applied when an enclosing
 * transaction rolls back after it ended. An undo runs with the scope's
 * ownership check lifted: it is the framework's own bookkeeping, and the
 * rollback that runs it may come from the frame of an enclosing scope
 * while the nested one is still running. A commit outside any
 * transaction stands once it returns, so its journal records nothing.
 */
export class RollbackJournal
{
    public static readonly displayName: string = "RollbackJournal";

    private readonly session: TransactionSession | null;
    private readonly state: UnitOfWorkState;

    private constructor(session: TransactionSession | null, state: UnitOfWorkState)
    {
        this.session = session;
        this.state = state;
    }

    /**
     * A journal for changes the calling code makes on the strength of
     * its work in `session`'s transaction.
     */
    public static forTransaction(session: TransactionSession, state: UnitOfWorkState): RollbackJournal
    {
        return new RollbackJournal(session, state);
    }

    /** The journal of a commit that stands once it returns: it records nothing. */
    public static forStandingCommit(state: UnitOfWorkState): RollbackJournal
    {
        return new RollbackJournal(null, state);
    }

    /**
     * Registers `undo` to run if a rollback undoes the transaction work
     * the calling code is doing: the rollback of the savepoint scope it
     * runs in or of one around it, or the transaction's own, a retried
     * attempt's included. A COMMIT drops it unrun, even one whose answer
     * was lost. This is how memory stays in step with the database: what
     * the unit of work changed on the strength of that work is put back
     * when the work is undone.
     *
     * Call it before making the change `undo` reverses. From a scope that
     * has already rolled back, or once the transaction is settling, the
     * registration throws, and the change is then never made. `undo` must
     * be synchronous: it runs during the rollback, and nothing would
     * await a promise it returned. It does nothing once the request the
     * scope belongs to has ended, and a journal made with
     * `forStandingCommit()` records nothing, since that commit stands once
     * it returns.
     *
     * ```ts
     * // Inside a transaction, an updated object's snapshot moves on once
     * // its UPDATE stands, and moves back if a rollback undoes the UPDATE.
     * const journal = RollbackJournal.forTransaction(session, state);
     * const recordBefore = entry.record;
     *
     * journal.record(() =>
     * {
     *     entry.record = recordBefore;
     * });
     *
     * entry.record = { ...recordBefore, snapshot: writtenShape };
     * ```
     */
    public record(undo: () => undefined): void
    {
        if (this.session === null)
        {
            return;
        }

        const state = this.state;

        // Named for what the calling code did, so a refusal from a scope
        // that has already rolled back says that, not how it is undone.
        this.session.registerRollbackListener(() =>
        {
            if (state.hasRequestEnded() === false)
            {
                state.runWithOwnershipCheckLifted(undo);
            }
        }, "unit-of-work change");
    }

    /**
     * Registers `undo` to run only if the transaction itself rolls back
     * — an attempt before a retry included — and never at the rollback
     * of a savepoint scope inside it, whatever scope the calling code
     * runs in. It runs after every undo `record()` registered, so it
     * meets memory as those undos left it, and a COMMIT drops it unrun,
     * even one whose answer was lost. Like `record()`'s undos, it must
     * be synchronous, runs with the ownership check lifted and does
     * nothing once the request has ended; a journal made with
     * `forStandingCommit()` records nothing. The registration throws
     * once the transaction has begun to settle, so call it before the
     * change `undo` reverses, which is then never made.
     */
    public recordForTransaction(undo: () => undefined): void
    {
        if (this.session === null)
        {
            return;
        }

        const state = this.state;

        this.session.registerTransactionRollbackListener(() =>
        {
            if (state.hasRequestEnded() === false)
            {
                state.runWithOwnershipCheckLifted(undo);
            }
        });
    }
}
