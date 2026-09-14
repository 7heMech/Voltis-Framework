import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * A statement, a raw statement or a second stream reached a
 * transaction while one of its streams is open. A stream holds the
 * session's statement queue until it is consumed or closed, so the
 * new work would wait behind it — and a consumer awaiting that work
 * inside its own iteration would deadlock itself. Refused at the
 * session's door instead, before anything is queued.
 */
export class TransactionStreamOpenError extends DatabaseError
{
    public static override readonly displayName: string = "TransactionStreamOpenError";

    public override readonly code = "database-transaction-stream-open" as const;
    public readonly connectionName: string;

    public constructor(connectionName: string, options?: { cause?: unknown })
    {
        super(
            `The transaction on connection '${connectionName}' has a stream open. A stream holds the session's ` +
            `statement queue until it is consumed or closed, so a statement issued now would wait behind it — ` +
            `and a consumer awaiting that statement would deadlock itself. Consume or break out of the stream ` +
            `first, or stream outside the transaction and write inside it.`,
            options
        );
        this.name = "TransactionStreamOpenError";
        this.connectionName = connectionName;
    }
}
