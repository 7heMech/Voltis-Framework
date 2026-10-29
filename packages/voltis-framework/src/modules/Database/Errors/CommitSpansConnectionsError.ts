import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";
import type {
    CommitSpansConnectionsDetails,
    CommitSpansConnectionsReason,
} from "@voltis/modules/Database/Types/CommitSpansConnectionsDetails";

/**
 * One commit would have to write through more than one connection: the
 * staged writes belong to tables on different connections, or the
 * commit ran inside a transaction on another connection, with none
 * open on the one the writes belong to — inside one open there too,
 * nested or outer, the commit flushes into that one instead, or is
 * refused with `CommitInReadOnlyTransactionError` when that one is
 * read-only. A commit is one transaction on one connection, so it is
 * refused before any SQL is sent.
 */
export class CommitSpansConnectionsError extends DatabaseError
{
    public static override readonly displayName: string = "CommitSpansConnectionsError";

    public override readonly code = "database-commit-spans-connections" as const;
    public readonly reason: CommitSpansConnectionsReason;

    /**
     * Every connection involved: the writes' connections, or the
     * transaction's and the writes'.
     */
    public readonly connectionNames: readonly string[];

    public constructor(details: CommitSpansConnectionsDetails, options?: { cause?: unknown })
    {
        super(CommitSpansConnectionsError.messageFor(details), options);
        this.name = "CommitSpansConnectionsError";
        this.reason = details.reason;
        this.connectionNames = details.reason === "staged-writes"
            ? details.connectionNames
            : [details.transactionConnectionName, details.stagedConnectionName];
    }

    private static messageFor(details: CommitSpansConnectionsDetails): string
    {
        if (details.reason === "ambient-transaction")
        {
            return `commit() ran inside a transaction on connection '${details.transactionConnectionName}', but ` +
                `the staged writes belong to connection '${details.stagedConnectionName}': a commit inside a ` +
                `transaction writes through that transaction. Open the transactional() on ` +
                `'${details.stagedConnectionName}', or commit outside it.`;
        }

        const quotedNames = details.connectionNames.map((connectionName) => `'${connectionName}'`).join(", ");

        return `commit() found staged writes for more than one connection (${quotedNames}): one commit is one ` +
            `transaction on one connection. Stage and commit each connection's writes in turn.`;
    }
}
