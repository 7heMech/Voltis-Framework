import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";
import type { LockStrength } from "@voltis/modules/Database/Types/LockStrength";

/**
 * A statement carrying a row lock a builder declared (`lockForUpdate()`
 * and its three siblings — at the top level, or nested in a CTE or a
 * subquery, in the builder's own statement or in a template it was
 * spliced into) was issued with no transaction active on the
 * connection running it. A row lock outside a transaction is released
 * at statement end and protects nothing — so the connection refuses it
 * before any socket is touched rather than run a statement whose lock
 * is a no-op.
 */
export class LockOutsideTransactionError extends DatabaseError
{
    public static override readonly displayName: string = "LockOutsideTransactionError";

    public override readonly code = "database-lock-outside-transaction" as const;
    public readonly connectionName: string;
    public readonly strength: LockStrength;

    public constructor(connectionName: string, strength: LockStrength, options?: { cause?: unknown })
    {
        super(
            `A 'for ${strength}' row lock on connection '${connectionName}' was requested outside a transaction. ` +
            `A lock outside a transaction is released at statement end and protects nothing — run the query ` +
            `inside transaction(...) or on a transaction handle.`,
            options
        );
        this.name = "LockOutsideTransactionError";
        this.connectionName = connectionName;
        this.strength = strength;
    }
}
