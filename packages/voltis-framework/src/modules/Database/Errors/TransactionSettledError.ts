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
 * or run what is queued, outside it, after a rollback too.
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
     * its left-over work too late to change the unit of work.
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
            default:
                return TransactionSettledError.unknownWork(work);
        }
    }

    private static unknownWork(work: never): never
    {
        throw new Error(`unknown settled-transaction work '${String(work)}'`);
    }
}
