import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { TransactionSession } from "@voltis/modules/Database/Transactions/TransactionSession";
import type { TransactionCommitOutcome } from "@voltis/modules/Database/Types/TransactionCommitListener";
import type { TransactionHook } from "@voltis/modules/Database/Types/TransactionHook";

/**
 * Queues the unit of work's after-commit hooks on a transaction — the
 * callbacks, released domain events and declared events of the commits
 * and `transactional()` calls inside it — and drops every one of them
 * when the transaction commits after the request scope settling it has
 * ended: they would run for a request that is over, whose objects are
 * no longer usable and whose events no listener may receive.
 *
 * The scope that counts is the one settling the transaction, the frame
 * of the code that opened it, never the one that queued a hook: work in
 * a scope that ended inside the transaction — `runInScope()` work, an
 * in-process command — hands its hooks to the transaction's COMMIT, to
 * run in the frame that settles it. A transaction opened outside any
 * scope runs its hooks, frameless. The hooks other code queues on the
 * transaction are the Database layer's, and run as they always do.
 *
 * The check runs once, in the commit listener, when the COMMIT is
 * acknowledged: a scope that ends while the hooks run leaves the rest to
 * run, each failing under the after-commit failure mode when it needs
 * the request, as a commit's do once its writes have stood. The drop is
 * warned of, counted, unless the `transactional()` call that opened the
 * transaction reports it with its own refusal.
 */
export class TransactionHookQueue
{
    public static readonly displayName: string = "TransactionHookQueue";

    // One queue per transaction, kept beside it rather than on it, so the
    // Database layer's session carries nothing of the unit of work's;
    // weak, so a settled transaction leaves with its last reference.
    private static readonly queues: WeakMap<TransactionSession, TransactionHookQueue> = new WeakMap();

    private readonly session: TransactionSession;
    private queuedHookCount: number = 0;
    private isDroppedAtCommit: boolean = false;
    private isReportedByCaller: boolean = false;

    private constructor(session: TransactionSession)
    {
        this.session = session;
    }

    /**
     * The queue for `session`'s transaction, created on first use, which
     * registers the commit listener that decides whether its hooks run.
     */
    public static of(session: TransactionSession): TransactionHookQueue
    {
        const existingQueue = TransactionHookQueue.queues.get(session);

        if (existingQueue !== undefined)
        {
            return existingQueue;
        }

        const queue = new TransactionHookQueue(session);

        session.registerCommitListener((outcome) =>
        {
            queue.settleAtCommit(outcome);

            return undefined;
        });
        TransactionHookQueue.queues.set(session, queue);

        return queue;
    }

    /** Whether the COMMIT found the scope settling the transaction ended, and dropped the hooks. */
    public get wasDroppedAtCommit(): boolean
    {
        return this.isDroppedAtCommit;
    }

    /** How many of the queued hooks the COMMIT dropped: all of them, or none. */
    public get droppedHookCount(): number
    {
        return this.isDroppedAtCommit ? this.queuedHookCount : 0;
    }

    /** Queues `hooks` to run after the transaction's COMMIT, unless it drops them. */
    public queue(hooks: readonly TransactionHook[]): void
    {
        for (const hook of hooks)
        {
            this.session.queueAfterCommitHook(async () =>
            {
                if (this.isDroppedAtCommit)
                {
                    return;
                }

                await hook();
            });
            this.queuedHookCount += 1;
        }
    }

    /**
     * Leaves the warning for a drop to the `transactional()` call that
     * opened the transaction, which refuses with its own.
     */
    public leaveReportToCaller(): void
    {
        this.isReportedByCaller = true;
    }

    private settleAtCommit(outcome: TransactionCommitOutcome): void
    {
        if (outcome !== "committed" || TransactionHookQueue.isSettlingScopeEnded() === false)
        {
            return;
        }

        this.isDroppedAtCommit = true;

        if (this.isReportedByCaller || this.queuedHookCount === 0)
        {
            return;
        }

        log().channel("Database").warn(
            `A transaction on '${this.session.connectionName}' committed after the request scope settling it had ` +
            `ended. Its writes stand, but the unit of work's ${this.queuedHookCount} after-commit hook(s) queued in ` +
            `it, its afterCommit callbacks and events, were dropped. Await the transaction before the handler or ` +
            `command returns.`,
            { connection: this.session.connectionName, droppedHookCount: this.queuedHookCount }
        );
    }

    /** Whether the code settling the transaction runs in a request scope that has ended. */
    private static isSettlingScopeEnded(): boolean
    {
        return RequestScope.currentFrame()?.requestScopedInstanceStore.isDisposed === true;
    }
}
