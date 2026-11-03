import type { TransactionOptions } from "@voltis/modules/Database/Types/TransactionOptions";
import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";

/**
 * Options for `transactional(work, options)`: every `TransactionOptions`
 * value, plus the connection to run on, a callback for after the real
 * COMMIT, which receives what `work` returned, and events to deliver
 * then. None of the additions is a transaction option:
 * `transactional()` removes them before it opens the transaction, so
 * the rule that a nested transaction's options must match the outer
 * one's never sees them.
 */
export type TransactionalOptions<ResultType> = TransactionOptions & {
    /** The connection to run on. Omitted, the default connection. */
    readonly connection?: string;

    /**
     * Runs once, after the outermost COMMIT, with what `work` returned,
     * and after the callbacks queued inside `work` that a commit inside
     * it took; one no commit took is dropped at the COMMIT, never run.
     * A rolled-back or retried attempt discards it. A failure follows
     * the outermost transaction's mode: its `afterCommitHookFailure`
     * option, else `database.transactions.afterCommitHookFailure`.
     */
    readonly afterCommit?: (result: ResultType) => void | Promise<void>;

    /**
     * Application events to deliver once, after the outermost COMMIT,
     * behind the `afterCommit` callback: an array, or a function called
     * with what `work` returned once it returns, so an id the database
     * assigned inside `work` is readable. A rolled-back or retried
     * attempt discards them, and a nested call's go with its savepoint
     * when it rolls back. An array holding a domain event, or anything
     * that is not an event, is refused before the transaction opens; one
     * the function returns, before the transaction commits, which rolls
     * it back. A failed delivery follows the `afterCommit` callback's
     * failure mode.
     */
    readonly events?: readonly DispatchableEvent[] | ((result: ResultType) => readonly DispatchableEvent[]);
};
