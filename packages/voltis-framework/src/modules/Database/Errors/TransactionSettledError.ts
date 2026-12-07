import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";
import type { TransactionSettledWork } from "@voltis/modules/Database/Types/TransactionSettledWork";

/**
 * Work reached a transaction after it settled; `work` names which.
 * Through its handle (`handle use`) — a statement queued or consumed
 * after COMMIT / ROLLBACK, or a second `commit()` / `rollback()` on a
 * manual handle: a handle is single-use by design, its pooled
 * connection went back to the pool at settlement, so late work must
 * fail loudly here rather than execute against a connection another
 * caller may now hold. Or as a change to the unit of work
 * (`unit-of-work change`) — a staging, `unstage()`, `discard()`,
 * `afterCommit()` or a `commit()` — from work the transaction started
 * and did not await: the change would belong to the transaction, and a
 * commit, from that work or a later one, would write what is staged,
 * or run what is queued, outside it, after a rollback too. Or as the
 * rows of a repository read or an upsert (`tracked read`) the
 * transaction started and did not await: they were read inside it, so
 * they show what it changed, which a rollback undoes, and tracked they
 * would be handed out and written back. Or as a job queued (`queue push`)
 * by work the transaction started and did not await, even inside a
 * transaction that work opened itself: the push came too late to stand
 * or fall with the transaction. Or as what a framework module does once
 * a write it made stands (`after-commit work`), held for the COMMIT by
 * work the transaction started and did not await.
 *
 * Thrown by the handle or the unit of work, never translated from the
 * server.
 */
export class TransactionSettledError extends DatabaseError
{
    public static override readonly displayName: string = "TransactionSettledError";

    public override readonly code = "database-transaction-settled" as const;
    public readonly connectionName: string;

    /**
     * How the transaction settled — what makes its handle spent, and
     * its left-over work too late to change the unit of work. It is the
     * outcome settlement had when the refusal was made: a COMMIT the
     * server then refuses turns `committed` into a rollback, which a
     * refusal made while the COMMIT was in flight does not say.
     */
    public readonly settledOutcome: "committed" | "rolled back";

    /** What reached the transaction after it settled. */
    public readonly work: TransactionSettledWork;

    public constructor(
        connectionName: string,
        settledOutcome: "committed" | "rolled back",
        work: TransactionSettledWork,
        options?: { cause?: unknown }
    )
    {
        super(TransactionSettledError.messageFor(connectionName, settledOutcome, work), options);
        this.name = "TransactionSettledError";
        this.connectionName = connectionName;
        this.settledOutcome = settledOutcome;
        this.work = work;
    }

    private static messageFor(connectionName: string, settledOutcome: "committed" | "rolled back", work: TransactionSettledWork): string
    {
        switch (work)
        {
            case "handle use":
                return `The transaction on connection '${connectionName}' has already settled — it ${settledOutcome}. ` +
                    `A transaction handle is single-use: its connection returned to the pool at settlement, so ` +
                    `work reaching the handle now never touches the database. Open a new transaction for further ` +
                    `statements.`;
            case "unit-of-work change":
                return `An object was staged, removed, restored or unstaged, the staged writes committed or ` +
                    `discarded, or an after-commit callback queued, by work the transaction on connection ` +
                    `'${connectionName}' started and did not await, after that transaction had settled — it ` +
                    `${settledOutcome}. Work a transaction starts and does not await cannot change the unit of work ` +
                    `once the transaction has settled: a commit, from that work or a later one, would write what is ` +
                    `staged, and run what is queued, outside the transaction. Await everything the transaction's ` +
                    `work starts before the work returns.`;
            case "tracked read":
                return `The rows of a repository read or an upsert came back, after the transaction on ` +
                    `connection '${connectionName}' had settled — it ${settledOutcome} — from a read it started ` +
                    `and did not await. The read ran inside the transaction, so the rows show what the ` +
                    `transaction had changed, which a rollback undoes; they are not tracked. Await everything the ` +
                    `transaction's work starts before the work returns.`;
            case "queue push":
                return `A job was queued by work the transaction on connection '${connectionName}' started and did ` +
                    `not await, after that transaction had settled — it ${settledOutcome}. A job exists only if ` +
                    `every transaction around the call stands, and this one was over before the job could stand or ` +
                    `fall with it, so that work cannot queue one, even inside a transaction it opens itself. Await ` +
                    `everything the transaction's work starts before the work returns.`;
            case "after-commit work":
                return `Work that waits for a COMMIT was handed to the transaction on connection '${connectionName}' by ` +
                    `work that transaction started and did not await, after it had settled — it ${settledOutcome}. ` +
                    `What follows a write made inside a transaction, such as the event for a row it inserted, runs only ` +
                    `if that transaction commits, and this one was over before the work could wait for it. Await ` +
                    `everything the transaction's work starts before the work returns.`;
            default:
                return TransactionSettledError.unknownWork(work);
        }
    }

    private static unknownWork(work: never): never
    {
        throw new Error(`unknown settled-transaction work '${String(work)}'`);
    }
}
