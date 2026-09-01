import { log } from "@voltis/modules/Logging/Helpers/log";
import type { OpenManualTransaction } from "@voltis/modules/Database/Types/OpenManualTransaction";
import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";

/**
 * Per-invocation database state, resolved through the active request
 * scope's instance store — one instance per HTTP request, console
 * command invocation, or out-of-band frame, never shared across
 * concurrent work.
 *
 * It carries two concerns. The sticky read-your-writes flags: once an
 * invocation performs a write-routed query on a connection, that
 * connection's name is flagged here and the invocation's later
 * read-routed queries stay on the write side, so replication lag can
 * never lose the caller's own writes. And the open-manual-transaction
 * registry: every `beginTransaction()` handle opened inside a live
 * frame registers here, so a handle still open when the request
 * settles is rolled back, its connection returned to the pool, and
 * the leak named in a warning. Both ride a request-scoped SERVICE
 * rather than a channel context deliberately — the instance store
 * exists in every frame kind, so they behave identically for HTTP,
 * console, and out-of-band work.
 */
export class DatabaseRequestState
{
    private readonly stickyWriteConnectionNames = new Set<string>();
    private readonly openManualTransactionRegisteredAtMs = new Map<OpenManualTransaction, number>();
    private hasRegisteredDisposalListener = false;

    public flagStickyWrite(connectionName: string): void
    {
        this.stickyWriteConnectionNames.add(connectionName);
    }

    public hasStickyWrite(connectionName: string): boolean
    {
        return this.stickyWriteConnectionNames.has(connectionName);
    }

    /**
     * Arm the leak net for one open manual transaction. The `store`
     * parameter is this instance's OWN store — the caller resolved
     * this state through it, and passes it in because the state's DI
     * factory is zero-argument. The disposal listener is registered
     * once, on the first open handle, and sweeps whatever is still
     * open when the request settles.
     */
    public registerOpenManualTransaction(handle: OpenManualTransaction, store: RequestScopedInstanceStore): void
    {
        this.openManualTransactionRegisteredAtMs.set(handle, performance.now());

        if (this.hasRegisteredDisposalListener)
        {
            return;
        }

        this.hasRegisteredDisposalListener = true;
        store.onDispose(() =>
        {
            this.rollBackLeakedManualTransactions();
        });
    }

    /** A settled handle needs no net — the settle path clears its registration. */
    public clearSettledManualTransaction(handle: OpenManualTransaction): void
    {
        this.openManualTransactionRegisteredAtMs.delete(handle);
    }

    /**
     * The store-disposal sweep: every handle still open when its
     * request settled is a leak — named in a warning and rolled back
     * so the held connection returns to the pool instead of sitting
     * in a transaction until the server's idle timeout kills the
     * session. The rollback is fire-and-forget (disposal is
     * synchronous, inside the kernels' `finally` paths); its explicit
     * `.catch` keeps a rollback failure out of the
     * unhandled-rejection channel and logs it instead.
     */
    private rollBackLeakedManualTransactions(): void
    {
        try
        {
            for (const [handle, registeredAtMonotonicMs] of this.openManualTransactionRegisteredAtMs)
            {
                // Per-handle isolation: this is a best-effort cleanup
                // net, so one handle's failure — a throwing property, a
                // logger in a bad state — must never strand the
                // remaining leaked connections unswept.
                try
                {
                    this.rollBackOneLeakedTransaction(handle, registeredAtMonotonicMs);
                }
                catch (handleSweepFailure)
                {
                    this.reportSweepFailure(handle, handleSweepFailure);
                }
            }
        }
        finally
        {
            this.openManualTransactionRegisteredAtMs.clear();
        }
    }

    private rollBackOneLeakedTransaction(handle: OpenManualTransaction, registeredAtMonotonicMs: number): void
    {
        if (handle.isSettled)
        {
            return;
        }

        const openForMs = Math.round(performance.now() - registeredAtMonotonicMs);

        log().channel("Database").warn(
            `A manual transaction on '${handle.connectionName}' was still open when its request ` +
            `settled — rolling it back and returning the connection to the pool. It had been open ` +
            `for ${openForMs}ms; settle every beginTransaction() handle with commit() or rollback() ` +
            `before the request ends.`,
            { connection: handle.connectionName, openForMs }
        );

        handle.rollback().catch((rollbackFailure: unknown) =>
        {
            this.reportSweepFailure(handle, rollbackFailure);
        });
    }

    /**
     * The sweep's one failure sink. Reporting itself must not throw —
     * a logger in a bad state during teardown would otherwise strand
     * the remaining handles — so a reporting failure falls back to
     * `reportError`, the same last-resort channel the instance store's
     * disposal uses.
     */
    private reportSweepFailure(handle: OpenManualTransaction, sweepFailure: unknown): void
    {
        try
        {
            log().channel("Database").warn(
                `Rolling back the leaked manual transaction on '${handle.connectionName}' failed — ` +
                `the connection is likely already gone, and its pool heals independently.`,
                {
                    connection: handle.connectionName,
                    error: sweepFailure instanceof Error ? sweepFailure.message : String(sweepFailure),
                }
            );
        }
        catch (reportingFailure)
        {
            reportError(reportingFailure);
        }
    }
}
