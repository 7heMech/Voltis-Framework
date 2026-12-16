import { ConnectionLostError } from "#voltis/modules/Database/Errors/ConnectionLostError";
import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import { PooledConnectionState } from "#voltis/modules/Database/Types/PooledConnectionState";
import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import { StreamReleaseOutcome } from "#voltis/modules/Database/Query/Execution/Types/StreamReleaseOutcome";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "#voltis/modules/Logging/Helpers/log";
import type { ColumnCipher } from "#voltis/modules/Database/Query/Execution/ColumnCipher";
import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { ConnectionPool } from "#voltis/modules/Database/Pool/ConnectionPool";
import type { DatabaseRequestState } from "#voltis/modules/Database/Internal/DatabaseRequestState";
import type { DriverCursor } from "#voltis/modules/Database/Types/DriverCursor";
import type { OpenStream } from "#voltis/modules/Database/Query/Execution/Types/OpenStream";
import type { PooledConnection } from "#voltis/modules/Database/Pool/PooledConnection";
import type { ReadWriteRouter } from "#voltis/modules/Database/Internal/ReadWriteRouter";
import type { StatementAnnotator } from "#voltis/modules/Database/Query/Execution/StatementAnnotator";
import type { StreamConnectionLease } from "#voltis/modules/Database/Query/Execution/Types/StreamConnectionLease";

export type PooledStreamLeaseDependencies = {
    readonly connectionName: string;
    readonly statement: CompiledStatement;
    readonly batchSize: number;
    readonly router: ReadWriteRouter;

    /** The nature the builder declared from its statement node — what the side resolves from at the first pull. */
    readonly naturalSide: ConnectionSide;
    readonly pinnedSide: ConnectionSide | null;
    readonly poolForSide: (side: ConnectionSide) => ConnectionPool;
    readonly annotator: StatementAnnotator;
    readonly cipher: ColumnCipher;
};

/**
 * A stream's lease outside a transaction: the side is resolved and a
 * pooled connection acquired at the FIRST PULL — so a write issued
 * between `stream()` and that pull moves the stream to the write side
 * under sticky — the cursor opened on it, and the stream registered
 * with the invocation's leak net when a live request scope exists.
 *
 * Acquire is all-or-nothing: everything after the connection is
 * checked out runs inside one try, and ANY failure — the cursor open
 * or arming the leak net — unwinds through `release()`, the lease's
 * one teardown. That matters because arming can genuinely fail (the
 * request state resolves through the frame's store, which a request
 * settling mid-await disposes), and a failure to arm the net must
 * never itself become the leak it exists to prevent — the rule
 * `TransactionRunner` follows for its own arming.
 *
 * Release judges the CONNECTION's health, never the error's class: a
 * connection loss (or a death the driver announced) releases a corpse
 * for eviction with no cursor close; any other failure closes the
 * cursor and then probes the connection with the driver's ping, so a
 * decode failure that killed the connection — which the taxonomy
 * cannot tell from a query-class failure — never hands a dead
 * connection back as healthy.
 */
export class PooledStreamLease implements StreamConnectionLease
{
    private readonly connectionName: string;
    private readonly statement: CompiledStatement;
    private readonly batchSize: number;
    private readonly router: ReadWriteRouter;
    private readonly naturalSide: ConnectionSide;
    private readonly pinnedSide: ConnectionSide | null;
    private readonly poolForSide: (side: ConnectionSide) => ConnectionPool;
    private readonly annotator: StatementAnnotator;
    private readonly cipher: ColumnCipher;

    private pool: ConnectionPool | null = null;
    private pooledConnection: PooledConnection | null = null;
    private cursor: DriverCursor | null = null;
    private registry: { readonly state: DatabaseRequestState; readonly stream: OpenStream } | null = null;

    public constructor(dependencies: PooledStreamLeaseDependencies)
    {
        this.connectionName = dependencies.connectionName;
        this.statement = dependencies.statement;
        this.batchSize = dependencies.batchSize;
        this.router = dependencies.router;
        this.naturalSide = dependencies.naturalSide;
        this.pinnedSide = dependencies.pinnedSide;
        this.poolForSide = dependencies.poolForSide;
        this.annotator = dependencies.annotator;
        this.cipher = dependencies.cipher;
    }

    public async acquire(stream: OpenStream): Promise<DriverCursor>
    {
        const side = await this.router.resolveSideForOperation(this.naturalSide, this.pinnedSide);
        const pool = this.poolForSide(side);
        const pooledConnection = await pool.acquire();

        this.pool = pool;
        this.pooledConnection = pooledConnection;

        try
        {
            this.cursor = await pooledConnection.driverConnection.openCursor(
                this.annotator.annotate(await this.cipher.encryptMarkedBinds(this.statement)),
                this.batchSize
            );
            await this.register(stream);
        }
        catch (acquireFailure)
        {
            await this.releaseAfterFailedAcquire(acquireFailure);

            throw acquireFailure;
        }

        return this.cursor;
    }

    /**
     * Unwind a failed acquire through the lease's own teardown, so the
     * connection goes back however far the acquire got. The release's
     * own failure is reported rather than thrown: the caller is owed
     * the failure that ended the acquire, not the one that ended the
     * cleanup, and the pool heals a connection it never got back.
     */
    private async releaseAfterFailedAcquire(acquireFailure: unknown): Promise<void>
    {
        try
        {
            await this.release(StreamReleaseOutcome.Failed, acquireFailure);
        }
        catch (releaseFailure)
        {
            log().channel("Database").warn(
                `Releasing the '${this.connectionName}' stream connection after a failed acquire also failed — its pool heals independently.`,
                {
                    connection: this.connectionName,
                    error: ThrownValueDescriber.messageOf(releaseFailure),
                }
            );
        }
    }

    public async release(outcome: StreamReleaseOutcome, failure: unknown): Promise<void>
    {
        const pool = this.pool;
        const pooledConnection = this.pooledConnection;
        const cursor = this.cursor;

        // Nothing was checked out — a stream that never pulled, or a
        // lease already released, holds nothing to give back. The
        // CURSOR is deliberately not part of this test: an acquire that
        // checked a connection out and then failed to open its cursor
        // still has a connection to return.
        if (pool === null || pooledConnection === null)
        {
            return;
        }

        this.pool = null;
        this.pooledConnection = null;
        this.cursor = null;
        this.clearRegistration();

        try
        {
            PooledStreamLease.markDeadOnConnectionLoss(pooledConnection, failure);

            // A connection-class failure skips the close: a native close
            // waits on a ready signal a terminated backend never sends.
            // A cursor that never opened has nothing to close either.
            if (cursor !== null && pooledConnection.state !== PooledConnectionState.Dead)
            {
                await cursor.close();

                if (outcome === StreamReleaseOutcome.Failed)
                {
                    await this.evictUnlessUsable(pooledConnection);
                }
            }
        }
        finally
        {
            await pool.release(pooledConnection);
        }
    }

    /**
     * The usability probe after a read failure whose class says
     * nothing about the connection: the driver's own ping. A failed
     * ping marks the connection dead — the pool evicts it at release —
     * with the probe's failure as the cause.
     */
    private async evictUnlessUsable(pooledConnection: PooledConnection): Promise<void>
    {
        try
        {
            await pooledConnection.driverConnection.ping();
        }
        catch (pingFailure)
        {
            pooledConnection.markDead(new ConnectionLostError(
                `the '${this.connectionName}' stream connection`,
                "the connection failed its usability probe after a stream read failed",
                { cause: pingFailure }
            ));
        }
    }

    /**
     * The invocation's leak net, when a live request scope exists: an
     * abandoned stream is closed when the request settles. Outside a
     * live scope there is no per-invocation store to register with and
     * nothing is armed — the same designed frameless no-op sticky
     * routing makes, and the reason a stream consumed outside any
     * request relies on its own `close()` or the idle watchdog.
     */
    private async register(stream: OpenStream): Promise<void>
    {
        const resolved = await this.router.resolveRequestState();

        if (resolved === null)
        {
            this.warnWhenRequestAlreadySettled(stream);

            return;
        }

        resolved.state.registerOpenStream(stream, resolved.store);
        this.registry = { state: resolved.state, stream };
    }

    /**
     * No live scope resolved, yet a frame exists: this first pull is a
     * continuation that outlived its request's settlement — the one
     * frameless case that is neither a script nor a test, and the one
     * where silence would cost a connection, because the stream now
     * holds a pooled connection that no leak net will ever close.
     */
    private warnWhenRequestAlreadySettled(stream: OpenStream): void
    {
        if (RequestScope.currentFrame() === null)
        {
            return;
        }

        log().channel("Database").warn(
            `A stream on '${this.connectionName}' opened after its request had settled — no leak net will close it. ` +
            `Finish or close() the stream yourself, or set 'streaming.idleTimeoutMs' so an abandoned one is reclaimed.`,
            {
                connection: this.connectionName,
                sql: stream.statementDescription.sql,
                parameterCount: stream.statementDescription.parameterCount,
            }
        );
    }

    private clearRegistration(): void
    {
        if (this.registry === null)
        {
            return;
        }

        this.registry.state.clearClosedStream(this.registry.stream);
        this.registry = null;
    }

    private static markDeadOnConnectionLoss(pooledConnection: PooledConnection, failure: unknown): void
    {
        if (failure instanceof ConnectionLostError && pooledConnection.state !== PooledConnectionState.Dead)
        {
            pooledConnection.markDead(failure);
        }
    }
}
