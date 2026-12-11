import type { TransactionSession } from "#voltis/modules/Database/Transactions/TransactionSession";
import type { TransactionHook } from "#voltis/modules/Database/Types/TransactionHook";

/** Each queued call is its own entry, even when the same function is queued twice. */
export type QueuedAfterCommitCallback = {
    readonly callback: TransactionHook;
    readonly transactionSession: TransactionSession | null;
};
