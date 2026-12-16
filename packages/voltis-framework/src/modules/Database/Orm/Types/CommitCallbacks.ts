import type { TransactionHook } from "#voltis/modules/Database/Types/TransactionHook";

/** Callbacks a completed write turn hands back to run outside its serial gate. */
export type CommitCallbacks = {
    readonly callbacks: readonly TransactionHook[];
    readonly connectionName: string | null;
};
