import type { TransactionOptions } from "@voltis/modules/Database/Types/TransactionOptions";

/**
 * Options for `transactional(work, options)`: every `TransactionOptions`
 * value, plus the connection to run on and a callback for after the
 * real COMMIT, which receives what `work` returned. Neither addition is
 * a transaction option: `transactional()` removes both before it opens
 * the transaction, so the rule that a nested transaction's options must
 * match the outer one's never sees them.
 */
export type TransactionalOptions<ResultType> = TransactionOptions & {
    /** The connection to run on. Omitted, the default connection. */
    readonly connection?: string;

    /**
     * Runs once, after the outermost COMMIT, with what `work` returned,
     * and after any callbacks queued inside `work`. A rolled-back or
     * retried attempt discards it; a failure follows
     * `database.transactions.afterCommitHookFailure`.
     */
    readonly afterCommit?: (result: ResultType) => void | Promise<void>;
};
