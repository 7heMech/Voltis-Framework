import type { StatementDescription } from "#voltis/modules/Database/Query/Execution/Types/StatementDescription";

/**
 * The structural slice of a stream that the request-settlement leak
 * net (`DatabaseRequestState`) holds, beside `OpenManualTransaction`:
 * just enough to name the leak and close it — deliberately not the
 * whole `ResultStream`, so the net's coupling stays as wide as its job.
 */
export type OpenStream = {
    readonly connectionName: string;

    /** True from the first pull until the connection is released — a closed stream needs no net. */
    readonly isOpen: boolean;

    readonly statementDescription: StatementDescription;

    /** Close the cursor and release the connection; idempotent. */
    close(): Promise<void>;

    /**
     * The cursor behind this stream is gone — a control statement on
     * its transaction closed it out from under the stream — so rows
     * already fetched are no longer part of an answer the stream can
     * honestly finish. Dropping them sends the next pull back to the
     * cursor, where the session's own settled and aborted guards say
     * what happened, instead of quietly handing out a buffer whose
     * transaction has ended.
     */
    dropFetchedRows(): void;
};
