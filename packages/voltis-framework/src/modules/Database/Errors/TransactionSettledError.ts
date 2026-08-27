import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * A transaction handle was used after its transaction settled — a
 * statement queued or consumed after COMMIT / ROLLBACK, or a second
 * `commit()` / `rollback()` on a manual handle. A handle is
 * single-use by design: its pooled connection went back to the pool
 * at settlement, so late work must fail loudly here rather than
 * execute against a connection another caller may now hold.
 *
 * Thrown by the handle, never translated from the server.
 */
export class TransactionSettledError extends DatabaseError
{
    public static override readonly displayName: string = "TransactionSettledError";

    public override readonly code = "database-transaction-settled" as const;
    public readonly connectionName: string;

    /** How the transaction settled — what makes this handle spent. */
    public readonly settledOutcome: "committed" | "rolled back";

    public constructor(
        connectionName: string,
        settledOutcome: "committed" | "rolled back",
        options?: { cause?: unknown }
    )
    {
        super(
            `The transaction on connection '${connectionName}' has already settled — it ${settledOutcome}. ` +
            `A transaction handle is single-use: its connection returned to the pool at settlement, so ` +
            `work reaching the handle now never touches the database. Open a new transaction for further ` +
            `statements.`,
            options
        );
        this.name = "TransactionSettledError";
        this.connectionName = connectionName;
        this.settledOutcome = settledOutcome;
    }
}
