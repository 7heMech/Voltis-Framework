import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";
import type { LockStrength } from "@voltis/modules/Database/Types/LockStrength";

/**
 * A locking select (`lockForUpdate()` and its three siblings) was
 * issued with no transaction active on its target. A row lock outside
 * a transaction is released at statement end and protects nothing —
 * so the builder refuses it before any socket is touched rather than
 * run a statement whose lock is a no-op.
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
