/**
 * The structural slice of a manual transaction handle that the
 * request-settlement leak net (`DatabaseRequestState`) holds — just
 * enough to name the leak and clean it up, deliberately not the whole
 * `ManualDatabaseTransaction`: the net's coupling to the handle stays
 * exactly as wide as its job.
 */
export type OpenManualTransaction = {
    readonly connectionName: string;

    /** True once the handle committed or rolled back — a settled handle needs no net. */
    readonly isSettled: boolean;

    /** Roll back and return the held connection to its pool. */
    rollback(): Promise<void>;
};
