import { AfterCommitHookFailureMode } from "@voltis/modules/Database/Types/AfterCommitHookFailureMode";
import { ConnectionPool } from "@voltis/modules/Database/Pool/ConnectionPool";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { ConnectionSideConfigMerger } from "@voltis/modules/Database/Internal/ConnectionSideConfigMerger";
import { ColumnCipher } from "@voltis/modules/Database/Query/Execution/ColumnCipher";
import { CursorCodec } from "@voltis/modules/Database/Query/Execution/CursorCodec";
import { DatabaseClosedError } from "@voltis/modules/Database/Errors/DatabaseClosedError";
import { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { DatabaseNotConfiguredError } from "@voltis/modules/Database/Errors/DatabaseNotConfiguredError";
import { DebugSqlRenderer } from "@voltis/modules/Database/Query/Execution/DebugSqlRenderer";
import { FragmentSplicer } from "@voltis/modules/Database/Sql/FragmentSplicer";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { PostgresQueryGrammar } from "@voltis/modules/Database/Query/Grammar/PostgresQueryGrammar";
import { RawSqlCompiler } from "@voltis/modules/Database/Sql/RawSqlCompiler";
import { ReadWriteRouter } from "@voltis/modules/Database/Internal/ReadWriteRouter";
import { RowAssembler } from "@voltis/modules/Database/Query/Execution/RowAssembler";
import { RowDecoder } from "@voltis/modules/Database/Query/Execution/RowDecoder";
import { StatementAnnotator } from "@voltis/modules/Database/Query/Execution/StatementAnnotator";
import { TaggedSqlCompiler } from "@voltis/modules/Database/Sql/TaggedSqlCompiler";
import { TransactionPlacement } from "@voltis/modules/Database/Transactions/TransactionPlacement";
import { TransactionRunner } from "@voltis/modules/Database/Transactions/TransactionRunner";
import { UnknownConnectionError } from "@voltis/modules/Database/Errors/UnknownConnectionError";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { PaginationRequestReader } from "@voltis/modules/Pagination/Request/PaginationRequestReader";
import type { BootCheckReport } from "@voltis/modules/Database/Types/BootCheckReport";
import type { DatabaseConfigShape, DatabaseConnectionConfig } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseShutdownReport } from "@voltis/modules/Database/Types/DatabaseShutdownReport";
import type { PaginationSettings } from "@voltis/modules/Pagination/PaginationSettings";
import type { QueryBuilderServices } from "@voltis/modules/Database/Query/Execution/Types/QueryBuilderServices";
import type { DatabaseDriver } from "@voltis/modules/Database/Drivers/DatabaseDriver";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ShutdownBudget } from "@voltis/modules/System/Shutdown/ShutdownBudget";
import type { StandaloneConnectionTarget } from "@voltis/modules/Database/Types/StandaloneConnectionTarget";
import type { TransactionPlacementOutcome } from "@voltis/modules/Database/Types/TransactionPlacementOutcome";
import { Clock } from "@voltis/modules/DateTime/Clock";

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
     * Default for `database.shutdownDrainGraceMs`: how long a drain
     * waits for in-use connections to be released before force-closing
     * them — one SHARED window, all pools draining concurrently inside
     * it. By drain time the HTTP listener has stopped and in-flight
     * requests have already drained, so a connection still held this
     * long is leaked or wedged.
     */
    public static readonly DEFAULT_DRAIN_IN_USE_GRACE_MS: number = 5_000;

    /**
     * Headroom the drain always leaves of the remaining shutdown
     * budget when clamping the grace: the force-closes after grace
     * expiry and the steps after this hook (container dispose, the
     * logger flush carrying the drain's own log lines) still need
     * time, and the drain must never be the step the watchdog names.
     */
    public static readonly DRAIN_BUDGET_MARGIN_MS: number = 1_000;

    private readonly instantiatedConnections = new Map<string, DatabaseConnection>();
    private readonly instantiatedPools: InstantiatedPool[] = [];

    private latestBootCheckReport: BootCheckReport | null = null;
    private latestShutdownReport: DatabaseShutdownReport | null = null;
    private hasBeenShutDown = false;

    // One reader for every connection: it reads a request against the
    // settings, never against a connection.
    private readonly paginationRequestReader: PaginationRequestReader;

    public constructor(
        private readonly databaseConfig: DatabaseConfigShape,
        private readonly container: ServiceContainer,
        private readonly fallbackApplicationName: string,
        private readonly driver: DatabaseDriver,
        private readonly paginationSettings: PaginationSettings
    )
    {
        this.paginationRequestReader = new PaginationRequestReader(paginationSettings);
    }

    /** The default connection, or a named one. */
    public connection(connectionName?: string): DatabaseConnection
    {
        const resolvedName = connectionName ?? this.requireDefaultConnectionName();

        // After shutdown, EVERY name fails at the door — cached and
        // never-used alike. Without this, a first-ever request for a
        // rarely-used name would fall through the cache miss, build
        // fresh pools nothing will ever drain (shutdown() is
        // idempotent and has already run), and hand back a working
        // connection whose next query opens a socket that keeps the
        // process alive past its clean exit. The guard sits after name
        // resolution deliberately: an app with `default: null` keeps
        // its persistent truth (`DatabaseNotConfiguredError`) over the
        // transient closed state.
        if (this.hasBeenShutDown)
        {
            throw new DatabaseClosedError(resolvedName);
        }
        const existingConnection = this.instantiatedConnections.get(resolvedName);

        if (existingConnection !== undefined)
        {
            return existingConnection;
        }

        const builtConnection = this.buildConnection(resolvedName);
        this.instantiatedConnections.set(resolvedName, builtConnection);

        return builtConnection;
    }

    /**
     * The name `connection()` resolves to when given none. Throws
     * `DatabaseNotConfiguredError` when the app declares no default
     * connection.
     */
    public defaultConnectionName(): string
    {
        return this.requireDefaultConnectionName();
    }

    /** The names declared in `database.connections`, in config order. */
    public configuredConnectionNames(): readonly string[]
    {
        return Object.keys(this.databaseConfig.connections);
    }

    /**
     * The write side of `connectionName`, resolved for one connection opened
     * outside the pools with `StandaloneConnection`, as plain data so it can
     * cross to a worker thread: a queue worker's lease thread renews its job's
     * lease through one. It resolves without opening a socket.
     *
     * The target holds the live password: never log or stringify it.
     */
    public standaloneConnectionTargetFor(connectionName: string): StandaloneConnectionTarget
    {
        if (this.hasBeenShutDown)
        {
            throw new DatabaseClosedError(connectionName);
        }

        // An own key only, so a name like `constructor` finds nothing.
        const connections = this.databaseConfig.connections;
        const entry = Object.hasOwn(connections, connectionName) ? connections[connectionName] : undefined;

        if (entry === undefined)
        {
            throw new UnknownConnectionError(connectionName, this.configuredConnectionNames());
        }

        const poolConfig = ConnectionSideConfigMerger.resolvePoolConfig(entry, ConnectionSide.Write);

        // PostgresDriver is the only driver, so it is the one named; the
        // pools' own acquire window caps the connect, as theirs does.
        return {
            driverName: "postgres",
            target: this.driver.resolveTarget({
                connectionName,
                side: ConnectionSide.Write,
                configuration: ConnectionSideConfigMerger.mergeForSide(entry, ConnectionSide.Write),
                fallbackApplicationName: this.fallbackApplicationName,
                connectTimeoutMs: poolConfig.acquireTimeoutMs,
            }),
        };
    }

    /**
     * Where work that must stand or fall with the transactions around the
     * calling code can go right now. `connectionName` is the connection the
     * work can write through, or `null` when it can join no transaction.
     */
    public async transactionPlacementFor(connectionName: string | null): Promise<TransactionPlacementOutcome>
    {
        return await TransactionPlacement.resolve(this.container, connectionName);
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
     * Drains every pool of every instantiated connection
     * CONCURRENTLY: new acquires fail, waiters are rejected, idle
     * connections close, and in-use connections share one grace
     * window — `database.shutdownDrainGraceMs`, clamped to what
     * remains of the run's shutdown budget — before the survivors are
     * force-closed, with a warning naming what had to be forced.
     * Total drain time is one grace window regardless of pool count.
     * Idempotent.
     */
    public async shutdown(shutdownBudget?: ShutdownBudget): Promise<void>
    {
        if (this.hasBeenShutDown)
        {
            return;
        }

        this.hasBeenShutDown = true;

        const drainStartedAtMs = performance.now();
        const effectiveGraceMs = this.resolveDrainGraceMs(shutdownBudget);

        const drainResults = await Promise.all(
            this.instantiatedPools.map(async ({ connectionName, side, pool }) =>
            {
                const drainResult = await pool.drain(effectiveGraceMs);

                if (drainResult.rejectedWaiterCount > 0 || drainResult.forceClosedCount > 0)
                {
                    log().channel("Database").warn(
                        `Draining the '${connectionName}' (${side}) pool turned away ` +
                        `${drainResult.rejectedWaiterCount} waiting caller(s) and force-closed ` +
                        `${drainResult.forceClosedCount} in-use connection(s) still held after ` +
                        `${effectiveGraceMs}ms.`,
                        {
                            connection: connectionName,
                            side,
                            rejectedWaiterCount: drainResult.rejectedWaiterCount,
                            forceClosedCount: drainResult.forceClosedCount,
                        }
                    );
                }

                return drainResult;
            })
        );

        this.latestShutdownReport = {
            drainedPoolCount: this.instantiatedPools.length,
            forceClosedCount: drainResults.reduce((total, result) => total + result.forceClosedCount, 0),
            rejectedWaiterCount: drainResults.reduce((total, result) => total + result.rejectedWaiterCount, 0),
            durationMs: performance.now() - drainStartedAtMs,
        };

        log().channel("Database").debug(
            `Database shutdown complete — ${this.instantiatedPools.length} pool(s) drained.`
        );
    }

    /**
     * The grace the drain will actually honour. The configured value
     * (default {@link DEFAULT_DRAIN_IN_USE_GRACE_MS}) is clamped to
     * the shutdown budget still remaining when the database's turn
     * comes — earlier steps (the HTTP drain, other hooks) may have
     * spent most of the ceiling — minus
     * {@link DRAIN_BUDGET_MARGIN_MS} of headroom for the force-closes
     * and the steps after this hook. A biting clamp is an operational
     * event worth a warning: the operator's configured grace was not
     * honoured. Without a budget (a direct call outside a shutdown
     * run) the configured value stands.
     */
    private resolveDrainGraceMs(shutdownBudget?: ShutdownBudget): number
    {
        const configuredGraceMs =
            this.databaseConfig.shutdownDrainGraceMs ?? DatabaseManager.DEFAULT_DRAIN_IN_USE_GRACE_MS;

        if (shutdownBudget === undefined)
        {
            return configuredGraceMs;
        }

        const clampCeilingMs = Math.max(0, Math.floor(shutdownBudget.remainingMs() - DatabaseManager.DRAIN_BUDGET_MARGIN_MS));

        if (configuredGraceMs <= clampCeilingMs)
        {
            return configuredGraceMs;
        }

        log().channel("Database").warn(
            `Database drain grace clamped from ${configuredGraceMs}ms to ${clampCeilingMs}ms — ` +
            `the shutdown budget (app.shutdown.timeoutMs) has ${Math.round(shutdownBudget.remainingMs())}ms ` +
            `left when the database's turn came. In-flight queries get the clamped window before ` +
            `force-close.`,
            {
                configuredGraceMs,
                clampedGraceMs: clampCeilingMs,
                remainingBudgetMs: Math.round(shutdownBudget.remainingMs()),
            }
        );

        return clampCeilingMs;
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
        const router = new ReadWriteRouter(connectionName, hasReadSide, entry.sticky ?? true, this.container);
        const rawCompiler = new RawSqlCompiler(dialect);

        // ONE fragment splicer for the tagged compiler and the query
        // grammar: a `sql` fragment inside a builder and a builder
        // inside a template renumber their binds through the same walk.
        const splicer = new FragmentSplicer(dialect);
        const taggedCompiler = new TaggedSqlCompiler(dialect, splicer);
        // One cipher per connection entry: the assembler decrypts with it and the
        // execution boundary encrypts with it, so both sides share one lockbox memo.
        const columnCipher = new ColumnCipher(this.container);
        const queryBuilderServices: QueryBuilderServices = {
            grammar: new PostgresQueryGrammar(dialect, splicer),
            assembler: new RowAssembler(new RowDecoder(), columnCipher),
            debugRenderer: new DebugSqlRenderer(),
            cursorCodec: new CursorCodec(this.container, this.paginationSettings.cursor),
            paginationRequestReader: this.paginationRequestReader,
            // The same name the connection's `application_name` carries,
            // so the annotation and `pg_stat_activity` agree on who the
            // app is.
            annotator: new StatementAnnotator({
                enabled: this.databaseConfig.annotations?.enabled ?? false,
                applicationName: this.fallbackApplicationName,
            }),
            columnCipher,
            settings: {
                streamIdleTimeoutMs: this.databaseConfig.streaming?.idleTimeoutMs ?? null,
                slowQueryThresholdMs: this.databaseConfig.logging?.slowQueryMs ?? null,
            },
            // The clock repository commits stamp with too, read per call, so
            // a clock bound after the connection was built still applies.
            statementClock: () => Clock.now(),
        };
        const transactionsConfig = this.databaseConfig.transactions;

        // One runner per connection entry — the transaction choke
        // point, sharing the connection's own pools, router, and
        // compilers so a transaction handle and the plain surface are
        // the same machinery down to the instance.
        const transactionRunner = new TransactionRunner({
            connectionName,
            writePool,
            readPool,
            router,
            dialect,
            rawCompiler,
            taggedCompiler,
            container: this.container,
            queryBuilderServices,
            defaultRetries: transactionsConfig?.defaultRetries ?? 0,
            configuredIdleInTransactionTimeoutMs: transactionsConfig?.idleInTransactionTimeoutMs ?? null,
            defaultAfterCommitHookFailureMode: transactionsConfig?.afterCommitHookFailure ?? AfterCommitHookFailureMode.Log,
            slowQueryThresholdMs: this.databaseConfig.logging?.slowQueryMs ?? null,
            slowTransactionThresholdMs: this.databaseConfig.logging?.slowTransactionMs ?? null,
        });

        return new DatabaseConnection({
            connectionName,
            writePool,
            readPool,
            router,
            rawCompiler,
            taggedCompiler,
            transactionRunner,
            queryBuilderServices,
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
