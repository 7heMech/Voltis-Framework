import { PooledStreamLease } from "@voltis/modules/Database/Internal/PooledStreamLease";
import { SessionStreamLease } from "@voltis/modules/Database/Transactions/SessionStreamLease";
import { TransactionScope } from "@voltis/modules/Database/Transactions/TransactionScope";
import type { ColumnCipher } from "@voltis/modules/Database/Query/Execution/ColumnCipher";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { ConnectionPool } from "@voltis/modules/Database/Pool/ConnectionPool";
import type { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import type { DriverQueryResult } from "@voltis/modules/Database/Types/DriverQueryResult";
import type { QueryTarget } from "@voltis/modules/Database/Query/Execution/QueryTarget";
import type { ReadWriteRouter } from "@voltis/modules/Database/Internal/ReadWriteRouter";
import type { ResolvedStreamOptions } from "@voltis/modules/Database/Query/Execution/Types/ResolvedStreamOptions";
import type { StatementAnnotator } from "@voltis/modules/Database/Query/Execution/StatementAnnotator";
import type { StreamConnectionLease } from "@voltis/modules/Database/Query/Execution/Types/StreamConnectionLease";

export type RoutedQueryTargetDependencies = {
    readonly connectionName: string;
    readonly runRouted: (naturalSide: ConnectionSide, statement: CompiledStatement) => Promise<DriverQueryResult>;
    readonly router: ReadWriteRouter;
    readonly pinnedSide: ConnectionSide | null;
    readonly poolForSide: (side: ConnectionSide) => ConnectionPool;
    readonly annotator: StatementAnnotator;
    readonly cipher: ColumnCipher;
};

/**
 * The connection's `QueryTarget`: every builder statement goes through
 * the connection's own routed execution — the ambient transaction
 * first, then the declared-lock refusal, then the router with the
 * view's pin — so `runRouted` stays the one routing choke point and a
 * pinned view's builders carry its pin, because each view builds its
 * own adapter over its own bound method.
 */
export class RoutedQueryTarget implements QueryTarget
{
    public readonly connectionName: string;

    private readonly dependencies: RoutedQueryTargetDependencies;

    public constructor(dependencies: RoutedQueryTargetDependencies)
    {
        this.connectionName = dependencies.connectionName;
        this.dependencies = dependencies;
    }

    /**
     * The execution boundary for encrypted columns: the binds the grammar
     * marked as an encrypted column's plaintext become tokens here, before
     * routing — a statement without such binds passes through as the
     * same object. Nothing later in the path encrypts.
     */
    public async execute(statement: CompiledStatement, naturalSide: ConnectionSide): Promise<DriverQueryResult>
    {
        return await this.dependencies.runRouted(naturalSide, await this.dependencies.cipher.encryptMarkedBinds(statement));
    }

    /**
     * A stream's lease is decided at the `stream()` CALL, not at its
     * first pull — the same creation-time rule a tagged handle
     * follows, and for the same reason: a stream is a long-lived
     * object, and which connection it belongs to must be settled where
     * the code that wrote it can see. So a stream created inside a
     * transaction callback belongs to that transaction however late it
     * is consumed (a pull after settlement fails loud rather than
     * quietly running pooled), and one created outside never joins a
     * transaction it is consumed in — which is exactly the shape the
     * transaction's own stream refusal recommends: stream outside,
     * write inside.
     *
     * The pooled lease resolves the side and acquires at the first
     * pull, so a write issued between `stream()` and that pull still
     * moves the stream to the write side under sticky.
     */
    public openStream(statement: CompiledStatement, naturalSide: ConnectionSide, options: ResolvedStreamOptions): StreamConnectionLease
    {
        const ambientSession = TransactionScope.activeSessionFor(this.connectionName);

        if (ambientSession !== null)
        {
            return new SessionStreamLease(ambientSession, statement, options.batchSize, this.dependencies.cipher);
        }

        return new PooledStreamLease({
            connectionName: this.connectionName,
            statement,
            batchSize: options.batchSize,
            router: this.dependencies.router,
            naturalSide,
            pinnedSide: this.dependencies.pinnedSide,
            poolForSide: this.dependencies.poolForSide,
            annotator: this.dependencies.annotator,
            cipher: this.dependencies.cipher,
        });
    }
}
