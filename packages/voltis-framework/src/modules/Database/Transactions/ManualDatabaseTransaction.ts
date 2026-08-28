import { DatabaseTransaction } from "@voltis/modules/Database/Transactions/DatabaseTransaction";

/**
 * The manual escape hatch's handle — `beginTransaction()` returns
 * this, the callback API never does. Same query surface, savepoint
 * scopes, and hooks as {@link DatabaseTransaction}; what it adds is
 * caller-owned settlement: `commit()` / `rollback()`, exactly once
 * (`TransactionSettledError` on the second settle), with every path
 * through user code belonging in `try` / `finally`.
 *
 * A manual transaction is NOT ambient — there is no callback subtree
 * to scope, so `db()` / `DB.*` elsewhere run as ordinary pooled work;
 * statements participate only through this handle. A handle opened
 * inside a live request scope is registered with the invocation's
 * leak net: still open when the request settles, it is rolled back
 * and the leak reported. Reach for this shape only when the callback
 * API genuinely cannot express the flow.
 */
export class ManualDatabaseTransaction extends DatabaseTransaction
{
    /** True once the handle committed or rolled back — a settled handle refuses all further work. */
    public get isSettled(): boolean
    {
        return this.session.isSettled;
    }

    /**
     * Send `COMMIT` and return the connection to the pool, then run
     * the `afterCommit` hooks under the transaction's hook-failure
     * policy. Committing an ABORTED transaction is refused with
     * `TransactionAbortedError` — the server would roll back anyway,
     * and a `commit()` that silently rolls back would lie; call
     * `rollback()` after a failure.
     */
    public async commit(): Promise<void>
    {
        await this.runner.settleManualTransaction(this.session, "commit");
    }

    /**
     * Send `ROLLBACK` and return the connection to the pool, then run
     * the `afterRollback` hooks. Valid — and the right call — on an
     * aborted transaction.
     */
    public async rollback(): Promise<void>
    {
        await this.runner.settleManualTransaction(this.session, "rollback");
    }
}
