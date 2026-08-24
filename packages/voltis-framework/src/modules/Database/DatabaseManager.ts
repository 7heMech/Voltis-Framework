import { ConnectionPool } from "@voltis/modules/Database/Pool/ConnectionPool";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { ConnectionSideConfigMerger } from "@voltis/modules/Database/Internal/ConnectionSideConfigMerger";
import { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { DatabaseNotConfiguredError } from "@voltis/modules/Database/Errors/DatabaseNotConfiguredError";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { RawSqlCompiler } from "@voltis/modules/Database/Sql/RawSqlCompiler";
import { ReadWriteRouter } from "@voltis/modules/Database/Internal/ReadWriteRouter";
import { TaggedSqlCompiler } from "@voltis/modules/Database/Sql/TaggedSqlCompiler";
import { UnknownConnectionError } from "@voltis/modules/Database/Errors/UnknownConnectionError";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { BootCheckReport } from "@voltis/modules/Database/Types/BootCheckReport";
import type { DatabaseConfigShape, DatabaseConnectionConfig } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseShutdownReport } from "@voltis/modules/Database/Types/DatabaseShutdownReport";
import type { DatabaseDriver } from "@voltis/modules/Database/Drivers/DatabaseDriver";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";

/**
 * One pool the manager has built, remembered with the identity the
 * shutdown fan-out drains it under and names in its log lines.
 */
type InstantiatedPool = {
    readonly connectionName: string;
    readonly side: ConnectionSide;
    readonly pool: ConnectionPool;
};

/**
 * The process-wide owner of every configured database connection:
 * `db("name")`, the `DB` facade, and constructor injection all
 * resolve through it. Connections are built LAZILY on first access
 * and cached — construction wires pools, router, and compilers but
 * opens no sockets, so a configured-but-unused connection costs
 * nothing.
 *
 * The manager also carries the boot check's report (for the
 * serve-time status box) and owns the shutdown fan-out: draining
 * every pool of every connection that was actually instantiated.
 */
export class DatabaseManager
{
    /**
     * How long a drain waits for in-use connections to be released
     * before force-closing them. Sits comfortably inside the
     * framework's shutdown budget — by drain time the HTTP listener
     * has stopped and in-flight requests have already drained, so a
     * connection still held this long is leaked or wedged.
     */
    public static readonly DRAIN_IN_USE_GRACE_MS: number = 5_000;

    private readonly instantiatedConnections = new Map<string, DatabaseConnection>();
    private readonly instantiatedPools: InstantiatedPool[] = [];

    private latestBootCheckReport: BootCheckReport | null = null;
    private latestShutdownReport: DatabaseShutdownReport | null = null;
    private hasBeenShutDown = false;

    public constructor(
        private readonly databaseConfig: DatabaseConfigShape,
        private readonly container: ServiceContainer,
        private readonly fallbackApplicationName: string,
        private readonly driver: DatabaseDriver
    ) {}

    /** The default connection, or a named one. */
    public connection(connectionName?: string): DatabaseConnection
    {
        const resolvedName = connectionName ?? this.requireDefaultConnectionName();
        const existingConnection = this.instantiatedConnections.get(resolvedName);

        if (existingConnection !== undefined)
        {
            return existingConnection;
        }

        const builtConnection = this.buildConnection(resolvedName);
        this.instantiatedConnections.set(resolvedName, builtConnection);

        return builtConnection;
    }

    /** The names declared in `database.connections`, in config order. */
    public configuredConnectionNames(): readonly string[]
    {
        return Object.keys(this.databaseConfig.connections);
    }

    /**
     * What the boot-time check concluded — `null` until the boot hook
     * has recorded a report.
     */
    public bootCheckReport(): BootCheckReport | null
    {
        return this.latestBootCheckReport;
    }

    public recordBootCheckReport(report: BootCheckReport): void
    {
        this.latestBootCheckReport = report;
    }

    /**
     * What the shutdown drain actually did — `null` until
     * {@link shutdown} has run. Read by the serve command's shutdown
     * narrative to give the database its own line beside the HTTP
     * drain, rather than a log-only mention.
     */
    public shutdownReport(): DatabaseShutdownReport | null
    {
        return this.latestShutdownReport;
    }

    /**
     * Drains every pool of every instantiated connection: new
     * acquires fail, waiters are rejected, idle connections close,
     * and in-use connections get {@link DRAIN_IN_USE_GRACE_MS} to
     * come home before being force-closed — with a warning naming
     * what had to be forced. Idempotent.
     */
    public async shutdown(): Promise<void>
    {
        if (this.hasBeenShutDown)
        {
            return;
        }

        this.hasBeenShutDown = true;

        const drainStartedAtMs = performance.now();
        let totalRejectedWaiterCount = 0;
        let totalForceClosedCount = 0;

        for (const { connectionName, side, pool } of this.instantiatedPools)
        {
            const drainResult = await pool.drain(DatabaseManager.DRAIN_IN_USE_GRACE_MS);

            totalRejectedWaiterCount += drainResult.rejectedWaiterCount;
            totalForceClosedCount += drainResult.forceClosedCount;

            if (drainResult.rejectedWaiterCount > 0 || drainResult.forceClosedCount > 0)
            {
                log().channel("Database").warn(
                    `Draining the '${connectionName}' (${side}) pool turned away ` +
                    `${drainResult.rejectedWaiterCount} waiting caller(s) and force-closed ` +
                    `${drainResult.forceClosedCount} in-use connection(s) still held after ` +
                    `${DatabaseManager.DRAIN_IN_USE_GRACE_MS}ms.`,
                    {
                        connection: connectionName,
                        side,
                        rejectedWaiterCount: drainResult.rejectedWaiterCount,
                        forceClosedCount: drainResult.forceClosedCount,
                    }
                );
            }
        }

        this.latestShutdownReport = {
            drainedPoolCount: this.instantiatedPools.length,
            forceClosedCount: totalForceClosedCount,
            rejectedWaiterCount: totalRejectedWaiterCount,
            durationMs: performance.now() - drainStartedAtMs,
        };

        log().channel("Database").debug(
            `Database shutdown complete — ${this.instantiatedPools.length} pool(s) drained.`
        );
    }

    private requireDefaultConnectionName(): string
    {
        if (this.databaseConfig.default === null)
        {
            throw new DatabaseNotConfiguredError();
        }

        return this.databaseConfig.default;
    }

    private buildConnection(connectionName: string): DatabaseConnection
    {
        const entry = this.databaseConfig.connections[connectionName];

        if (entry === undefined)
        {
            throw new UnknownConnectionError(connectionName, this.configuredConnectionNames());
        }

        const hasReadSide = entry.read !== undefined;
        const writePool = this.buildPoolForSide(connectionName, entry, ConnectionSide.Write);
        const readPool = hasReadSide ? this.buildPoolForSide(connectionName, entry, ConnectionSide.Read) : null;

        const dialect = new PostgresDialect();

        return new DatabaseConnection({
            connectionName,
            writePool,
            readPool,
            router: new ReadWriteRouter(connectionName, hasReadSide, entry.sticky ?? true, this.container),
            rawCompiler: new RawSqlCompiler(dialect),
            taggedCompiler: new TaggedSqlCompiler(dialect),
            slowQueryThresholdMs: this.databaseConfig.logging?.slowQueryMs ?? null,
            pinnedSide: null,
        });
    }

    private buildPoolForSide(
        connectionName: string,
        entry: DatabaseConnectionConfig,
        side: ConnectionSide
    ): ConnectionPool
    {
        const poolConfig = ConnectionSideConfigMerger.resolvePoolConfig(entry, side);

        const pool = new ConnectionPool(
            connectionName,
            side,
            poolConfig,
            // Merging per creation is what gives a multi-replica read
            // side a fresh random host for every physical connection.
            // The acquire window doubles as the driver-level connect
            // cap: a handshake the pool has already given up on
            // self-terminates instead of stalling on in the background.
            async () => await this.driver.connect(this.driver.resolveTarget({
                connectionName,
                side,
                configuration: ConnectionSideConfigMerger.mergeForSide(entry, side),
                fallbackApplicationName: this.fallbackApplicationName,
                connectTimeoutMs: poolConfig.acquireTimeoutMs,
            })),
            (maintenanceFailure: unknown) =>
            {
                // Pool maintenance has no waiting caller — reaper
                // backfills, validation-ping deaths, teardown close
                // failures — so this is where those surface instead of
                // being swallowed.
                log().channel("Database").warn(
                    `Pool maintenance on '${connectionName}' (${side}) hit a failure.`,
                    {
                        connection: connectionName,
                        side,
                        error: maintenanceFailure instanceof Error
                            ? maintenanceFailure.message
                            : String(maintenanceFailure),
                    }
                );
            }
        );

        this.instantiatedPools.push({ connectionName, side, pool });

        return pool;
    }
}
