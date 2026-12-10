import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LastResortErrorWriter } from "@voltis/modules/Logging/LastResortErrorWriter";
import type { OpenManualTransaction } from "@voltis/modules/Database/Types/OpenManualTransaction";
import type { OpenStream } from "@voltis/modules/Database/Query/Execution/Types/OpenStream";
import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";

/**
 * Per-invocation database state, resolved through the active request
 * scope's instance store — one instance per HTTP request, console
 * command invocation, job attempt or out-of-band frame, never shared
 * across concurrent work.
 *
 * It carries three concerns. The sticky read-your-writes flags: once a
 * request performs a write-routed query on a connection, that
 * connection's name is flagged in the state of the request's outermost
 * frame, and the request's later read-routed queries — a command's it
 * calls in-process included — stay on the write side, so replication
 * lag can never lose the caller's own writes. The open-manual-transaction
 * registry: every `beginTransaction()` handle opened inside a live
 * frame registers in that frame's state, so a handle still open when
 * the invocation that opened it settles is rolled back, its connection
 * returned to the pool, and the leak named in a warning; the unit of
 * work refuses a commit beside a handle open anywhere in the request. 
 * And the open-stream registry, the same net for the other object that 
 * holds a connection across awaits: a stream outside any transaction that 
 * nobody finished iterating is closed when the request settles — a stream 
 * inside a transaction is that transaction's to close, at its settlement, 
 * and never registers.
 * 
 * All three ride a request-scoped SERVICE rather than a channel
 * context deliberately — the instance store exists in every frame
 * kind, so they behave identically for HTTP, console, and out-of-band
 * work.
 */
export class DatabaseRequestState
{
    private readonly stickyWriteConnectionNames = new Set<string>();
    private readonly openManualTransactionRegisteredAtMs = new Map<OpenManualTransaction, number>();
    private readonly openStreamRegisteredAtMs = new Map<OpenStream, number>();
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
        this.armDisposalSweep(store);
    }

    /**
     * Whether a `beginTransaction()` handle on this connection is still
     * open in this invocation — what the unit of work refuses to commit
     * beside, since its writes would not be part of that transaction.
     */
    public hasOpenManualTransactionOn(connectionName: string): boolean
    {
        for (const handle of this.openManualTransactionRegisteredAtMs.keys())
        {
            if (handle.connectionName === connectionName && handle.isSettled === false)
            {
                return true;
            }
        }

        return false;
    }

    /**
     * Whether any `beginTransaction()` handle is still open in this
     * invocation, on any connection — what a queue push refuses to run
     * beside, since a handle is not ambient and nothing can tell whether the
     * pushing code is part of it.
     */
    public hasOpenManualTransaction(): boolean
    {
        for (const handle of this.openManualTransactionRegisteredAtMs.keys())
        {
            if (handle.isSettled === false)
            {
                return true;
            }
        }

        return false;
    }

    /** A settled handle needs no net — the settle path clears its registration. */
    public clearSettledManualTransaction(handle: OpenManualTransaction): void
    {
        this.openManualTransactionRegisteredAtMs.delete(handle);
    }

    /**
     * Arm the leak net for one open stream, on the same terms as a
     * manual transaction: `store` is this instance's OWN store, and the
     * disposal listener is registered once for both registries.
     */
    public registerOpenStream(stream: OpenStream, store: RequestScopedInstanceStore): void
    {
        this.openStreamRegisteredAtMs.set(stream, performance.now());
        this.armDisposalSweep(store);
    }

    /** A stream that reached its own end, or was closed, needs no net. */
    public clearClosedStream(stream: OpenStream): void
    {
        this.openStreamRegisteredAtMs.delete(stream);
    }

    /**
     * One disposal listener for both registries. The two halves never
     * share a connection, so neither waits on the other and the order
     * between them carries no weight: only pooled streams register,
     * each on its own pooled connection, while a stream opened inside a
     * transaction is closed by that transaction's settlement, which
     * takes the stream's slot before sending its terminal statement. A
     * leaked manual transaction's sweep-time rollback therefore closes
     * its own stream first, with no entry here.
     */
    private armDisposalSweep(store: RequestScopedInstanceStore): void
    {
        if (this.hasRegisteredDisposalListener)
        {
            return;
        }

        this.hasRegisteredDisposalListener = true;
        store.onDispose(() =>
        {
            this.closeLeakedStreams();
            this.rollBackLeakedManualTransactions();
        });
    }

    /**
     * The stream half of the store-disposal sweep: every stream still
     * open when its request settled is holding a connection nobody
     * will pull from again. Each close is fire-and-forget with its own
     * `.catch` — disposal is synchronous — and per-stream isolated, so
     * one broken stream cannot strand the rest.
     */
    private closeLeakedStreams(): void
    {
        try
        {
            for (const [stream, registeredAtMonotonicMs] of this.openStreamRegisteredAtMs)
            {
                try
                {
                    this.closeOneLeakedStream(stream, registeredAtMonotonicMs);
                }
                catch (streamSweepFailure)
                {
                    this.reportStreamSweepFailure(stream, streamSweepFailure);
                }
            }
        }
        finally
        {
            this.openStreamRegisteredAtMs.clear();
        }
    }

    private closeOneLeakedStream(stream: OpenStream, registeredAtMonotonicMs: number): void
    {
        if (stream.isOpen === false)
        {
            return;
        }

        const openForMs = Math.round(performance.now() - registeredAtMonotonicMs);

        log().channel("Database").warn(
            `A stream on '${stream.connectionName}' was still open when its request settled — closing its cursor ` +
            `and returning the connection to the pool. It had been open for ${openForMs}ms; finish every stream, ` +
            `break out of it, or close() it before the request ends.`,
            {
                connection: stream.connectionName,
                openForMs,
                sql: stream.statementDescription.sql,
                parameterCount: stream.statementDescription.parameterCount,
            }
        );

        stream.close().catch((closeFailure: unknown) =>
        {
            this.reportStreamSweepFailure(stream, closeFailure);
        });
    }

    private reportStreamSweepFailure(stream: OpenStream, sweepFailure: unknown): void
    {
        try
        {
            log().channel("Database").warn(
                `Closing the leaked stream on '${stream.connectionName}' failed — the connection is likely already ` +
                `gone, and its pool heals independently.`,
                {
                    connection: stream.connectionName,
                    error: ThrownValueDescriber.messageOf(sweepFailure),
                }
            );
        }
        catch (reportingFailure)
        {
            LastResortErrorWriter.write(
                "The logger failed while a leaked stream's failed close was being reported",
                reportingFailure
            );
        }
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
     * the remaining handles — so a reporting failure is written as one
     * line on stderr. It is not handed to the runtime as an uncaught
     * failure: the logger is what failed, so there is no log record to
     * write, and nothing here is a reason to end the process.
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
                    error: ThrownValueDescriber.messageOf(sweepFailure),
                }
            );
        }
        catch (reportingFailure)
        {
            LastResortErrorWriter.write(
                "The logger failed while a leaked manual transaction's failed rollback was being reported",
                reportingFailure
            );
        }
    }
}
