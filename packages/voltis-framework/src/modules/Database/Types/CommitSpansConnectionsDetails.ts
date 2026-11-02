/**
 * Why one commit would have to write through more than one connection.
 */
export type CommitSpansConnectionsReason = "staged-writes" | "ambient-transaction";

/**
 * What a `CommitSpansConnectionsError` reports for each reason:
 * connection names, never anything a write carried.
 */
export type CommitSpansConnectionsDetails =
    | {
        readonly reason: "staged-writes";

        /** Every connection the staged writes belong to, in staging order. */
        readonly connectionNames: readonly string[];
    }
    | {
        readonly reason: "ambient-transaction";

        /** The connection of the transaction the commit ran inside. */
        readonly transactionConnectionName: string;

        /** The connection the staged writes belong to. */
        readonly stagedConnectionName: string;
    };
