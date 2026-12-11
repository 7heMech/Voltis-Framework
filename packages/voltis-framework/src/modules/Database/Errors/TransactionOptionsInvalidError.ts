import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";

/**
 * A transaction was asked for with options the runner refuses —
 * before any socket is touched. The canonical cases: a value outside
 * its domain (`retries: -1`), a combination Postgres gives no meaning
 * (`deferrable` without serialisable + read-only), a nested scope
 * whose options contradict the transaction it joins (an explicit
 * `retries` on a nested scope included — retry policy belongs to the
 * transaction owner), and context misuse such as `beginTransaction()`
 * while an ambient transaction is already active on the connection.
 *
 * The throw site owns the message text because the failure modes are
 * heterogeneous; when the failure concerns one nameable option,
 * `optionName` carries it structurally for programmatic use.
 */
export class TransactionOptionsInvalidError extends DatabaseError
{
    public static override readonly displayName: string = "TransactionOptionsInvalidError";

    public override readonly code = "database-transaction-options-invalid" as const;
    public readonly optionName: string | null;

    public constructor(message: string, options?: { optionName?: string; cause?: unknown })
    {
        super(message, options);
        this.name = "TransactionOptionsInvalidError";
        this.optionName = options?.optionName ?? null;
    }
}
