import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import { UnitOfWorkEngine } from "#voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkEngine";
import { UnitOfWorkSettings } from "#voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import { DatabaseManagerTestWiring } from "#voltis/modules/Testing/Internal/Database/DatabaseManagerTestWiring";
import { FakeDriver } from "#voltis/modules/Testing/Internal/Database/FakeDriver";
import { TestEventDispatcher } from "#voltis/modules/Testing/Internal/Events/TestEventDispatcher";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import {
    resetGlobalDatabaseManager,
    setGlobalDatabaseManager,
} from "#voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import {
    resetGlobalUnitOfWorkEngine,
    setGlobalUnitOfWorkEngine,
} from "#voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseConfigShape, DatabaseConnectionConfig } from "#voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";
import type { DatabaseRequestState } from "#voltis/modules/Database/Internal/DatabaseRequestState";
import type { EncryptionManager } from "#voltis/modules/Encryption/EncryptionManager";
import type { EventRegistrar } from "#voltis/modules/Events/EventRegistrar";
import type { FakeDriverConnection, FakeDriverConnectionOptions, ScriptableQueryResult } from "#voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import type { PaginationSettings } from "#voltis/modules/Pagination/PaginationSettings";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";

export type FakeDatabaseOptions = {
    /** Gives `primary` a replica, so a test can see which side a statement takes. */
    readonly withReadReplica?: boolean;

    /**
     * Merged over the generated `primary` entry: a pool, a sticky
     * setting, a timeout.
     */
    readonly primaryOverrides?: Partial<DatabaseConnectionConfig>;

    /** Named connections beside `primary`, as `db("name")` reaches them. */
    readonly extraConnections?: Readonly<Record<string, DatabaseConnectionConfig>>;

    /**
     * `database.default`; `null` declares no default connection.
     * `"primary"` when absent.
     */
    readonly defaultConnection?: string | null;

    /**
     * Merged over the generated tree, key by key: a suite's own
     * `connections`, or its `transactions`, `orm`, `logging`,
     * `annotations` or `streaming` block. A suite that declares its own
     * `connections` or `default` here states them whole, so the options
     * above that shape them are refused beside them.
     */
    readonly databaseConfig?: Partial<DatabaseConfigShape>;

    /** The application name a connection without its own takes. */
    readonly fallbackApplicationName?: string;

    /**
     * What every fake connection is built with: an execute or close
     * latency, a description.
     */
    readonly connectionOptions?: FakeDriverConnectionOptions;

    /**
     * What a statement nothing else answers resolves with; the fake
     * connection's own default when absent.
     */
    readonly defaultResult?: ScriptableQueryResult;

    /**
     * Registered on the container, for the suites that read or write
     * an encrypted column.
     */
    readonly encryptionManager?: EncryptionManager;

    /**
     * Makes `bind()` bind the unit-of-work engine to its global slot
     * beside the manager, for the suites whose repositories and commit
     * methods reach it there. `create()` binds nothing, so it refuses
     * the option.
     */
    readonly withUnitOfWork?: boolean;

    /** Whether the unit of work runs as in production; `false` when absent. */
    readonly isProductionEnvironment?: boolean;

    /**
     * Registers the listeners the unit of work's commits deliver to, on
     * a dispatcher of the suite's own that nothing binds to the `Events`
     * facade; without it, every event a commit releases reaches nobody.
     */
    readonly registerListeners?: (events: EventRegistrar) => void;

    /**
     * The settings the cursor codec and the request reader read;
     * `makePaginationSettings()` when absent.
     */
    readonly paginationSettings?: PaginationSettings;

    /** Builds each request's `DatabaseRequestState`; a plain one when absent. */
    readonly requestStateFactory?: () => DatabaseRequestState;
};

/**
 * What a fake connection was opened for — never its resolved target,
 * which carries the credential.
 */
export type OpenedFakeConnection = {
    readonly connectionName: string;
    readonly side: ConnectionSide;

    /**
     * Its place among every connection the fake opened, in the order
     * they opened, from 1.
     */
    readonly connectionNumber: number;
};

/** One statement a fake connection ran, with the connection it ran on. */
export type RecordedStatement = OpenedFakeConnection & {
    readonly text: string;
    readonly parameters: readonly unknown[];
};

/** Narrows `statements()` to one side, one named connection, or both. */
export type RecordedStatementFilter = {
    readonly side?: ConnectionSide;
    readonly connectionName?: string;
};

/** Scripts or observes one fake connection as it opens. */
export type FakeConnectionPreparer = (connection: FakeDriverConnection, opened: OpenedFakeConnection) => void;

/**
 * A layer's answer to a statement no script matched, or `null` to
 * leave it to the default result.
 */
export type UnmatchedStatementAnswerer = (statement: CompiledStatement) => ScriptableQueryResult | null;

type TrackedConnection = OpenedFakeConnection & {
    readonly connection: FakeDriverConnection;
};

/**
 * A fake-driver `DatabaseManager` for the suites that need a database
 * without a server: the manager `DatabaseManagerTestWiring` builds,
 * over a `FakeDriver`, with every connection's statements recorded
 * beside the connection, side and open order they ran in, and a
 * unit-of-work engine.
 *
 * - **Answers.** A connection answers a statement from the first rule
 *   scripted on it that matches — a test's, through
 *   `prepareEachConnection()`, in the order they were scripted; then
 *   from the fake's answering layer, when it answers; then from the
 *   default result. So a test's script always beats the layer,
 *   whichever was installed first.
 * - **One layer per fake.** `FakeRuleDatabase` (the validation rules'
 *   checks) and `FakeOrmDatabase` (the ORM's rows) are the two layers,
 *   each building its own fake. They do not stack: nothing needs both,
 *   and the ORM layer answers every statement, so a layer after it
 *   would never be asked. The fake refuses a second layer.
 * - **Bound or not.** `create()` builds the fake alone, for a suite
 *   that holds its manager; `bind()` also binds the manager, and the
 *   engine when `withUnitOfWork` is set, to the global slots that
 *   `db()`, `DB`, the repositories and the commit methods read.
 *   `release()` shuts the manager down and clears what `bind()` set,
 *   once.
 *
 * Every connection's statements are listed connection by connection,
 * in the order the connections opened: the fake records no time
 * order across connections.
 */
export class FakeDatabase
{
    public static readonly DEFAULT_FALLBACK_APPLICATION_NAME: string = "voltis-fake-database";

    public readonly driver: FakeDriver;
    public readonly manager: DatabaseManager;
    public readonly container: ServiceContainer;

    /**
     * The unit-of-work engine over the tree's `orm` and `transactions`
     * blocks, as the framework module builds it.
     */
    public readonly engine: UnitOfWorkEngine;

    private readonly trackedConnections: TrackedConnection[] = [];
    private readonly openedConnections: FakeDriverConnection[] = [];
    private readonly connectionsBySide: ReadonlyMap<ConnectionSide, FakeDriverConnection[]> = new Map([
        [ConnectionSide.Read, []],
        [ConnectionSide.Write, []],
    ]);
    private readonly connectionPreparers: FakeConnectionPreparer[] = [];
    private readonly defaultResult: ScriptableQueryResult | null;
    private answeringLayer: UnmatchedStatementAnswerer | null = null;
    private readonly bindsUnitOfWork: boolean;
    private isBoundToGlobalSlots: boolean = false;
    private hasBeenReleased: boolean = false;

    private constructor(options: FakeDatabaseOptions)
    {
        FakeDatabase.refuseConflictingOptions(options);

        this.bindsUnitOfWork = options.withUnitOfWork === true;
        this.defaultResult = options.defaultResult ?? null;
        this.driver = new FakeDriver({
            ...(options.connectionOptions === undefined ? {} : { connectionOptions: options.connectionOptions }),
            configureNewConnection: (connection, target) =>
            {
                this.trackConnection(connection, { connectionName: target.connectionName, side: target.side });
            },
        });

        const databaseConfig = FakeDatabase.buildConfig(options);
        const wired = DatabaseManagerTestWiring.build({
            databaseConfig: databaseConfig,
            driver: this.driver,
            fallbackApplicationName: options.fallbackApplicationName ?? FakeDatabase.DEFAULT_FALLBACK_APPLICATION_NAME,
            ...(options.encryptionManager === undefined ? {} : { encryptionManager: options.encryptionManager }),
            ...(options.paginationSettings === undefined ? {} : { paginationSettings: options.paginationSettings }),
            ...(options.requestStateFactory === undefined ? {} : { requestStateFactory: options.requestStateFactory }),
        });

        this.manager = wired.manager;
        this.container = wired.container;
        this.engine = new UnitOfWorkEngine(
            UnitOfWorkSettings.fromConfig(databaseConfig.orm, databaseConfig.transactions, options.isProductionEnvironment ?? false),
            wired.container,
            TestEventDispatcher.releaserFor(wired.container, options.registerListeners)
        );
    }

    /**
     * Builds the fake alone: nothing is bound to a global slot, and no
     * logger is bootstrapped, so a suite that releases the fake — the
     * manager logs its shutdown — binds a test logger itself.
     */
    public static create(options: FakeDatabaseOptions = {}): FakeDatabase
    {
        if (options.withUnitOfWork !== undefined)
        {
            throw new Error("FakeDatabase.create() binds nothing, so withUnitOfWork belongs to bind().");
        }

        return new FakeDatabase(options);
    }

    /**
     * Builds the fake and binds its manager, and its engine when
     * `withUnitOfWork` is set, to their global slots. The test logger
     * is bootstrapped too, unless a test installed its own: the manager
     * logs its shutdown, and the unit of work its request-end report.
     */
    public static bind(options: FakeDatabaseOptions = {}): FakeDatabase
    {
        ensureTestLoggerBootstrapped();

        const database = new FakeDatabase(options);

        setGlobalDatabaseManager(database.manager);

        if (database.bindsUnitOfWork)
        {
            setGlobalUnitOfWorkEngine(database.engine);
        }

        database.isBoundToGlobalSlots = true;

        return database;
    }

    /** Every fake connection opened, in the order they opened — a live list. */
    public get connections(): readonly FakeDriverConnection[]
    {
        return this.openedConnections;
    }

    /**
     * The fake connections opened for one side, in the order they
     * opened — a live list.
     */
    public connectionsOn(side: ConnectionSide): readonly FakeDriverConnection[]
    {
        return this.connectionsBySide.get(side) ?? [];
    }

    /**
     * Prepares each fake connection as it opens — scripting its answers
     * or recording it — and every connection already open, so a
     * preparer added after the first statement still reaches them all.
     * Each connection meets each preparer once, in the order they were
     * added.
     */
    public prepareEachConnection(prepare: FakeConnectionPreparer): this
    {
        this.connectionPreparers.push(prepare);

        for (const tracked of this.trackedConnections)
        {
            prepare(tracked.connection, FakeDatabase.factsOf(tracked));
        }

        return this;
    }

    /**
     * Installs the fake's answering layer: what every connection asks
     * for a statement no rule scripted on it matched, before its default
     * result. One per fake: a second is refused, since the layers do
     * not stack.
     */
    public answerUnmatchedStatementsWith(answer: UnmatchedStatementAnswerer): this
    {
        if (this.answeringLayer !== null)
        {
            throw new Error("FakeDatabase takes one answering layer: the layers do not stack.");
        }

        this.answeringLayer = answer;

        for (const tracked of this.trackedConnections)
        {
            tracked.connection.scriptFallbackResult(answer);
        }

        return this;
    }

    /**
     * Every statement run, connection by connection in the order they
     * opened, narrowed by `filter`.
     */
    public statements(filter: RecordedStatementFilter = {}): readonly RecordedStatement[]
    {
        return this.trackedConnections
            .filter((tracked) => FakeDatabase.matchesFilter(tracked, filter))
            .flatMap((tracked) => tracked.connection.executedStatements.map((statement) => ({
                ...FakeDatabase.factsOf(tracked),
                text: statement.text,
                parameters: statement.parameters,
            })));
    }

    /**
     * Shuts the manager down and clears the global slots `bind()` set.
     * Idempotent: a second call clears nothing, so it can never unbind
     * a fake another test bound since.
     */
    public async release(): Promise<void>
    {
        await this.manager.shutdown();

        if (this.hasBeenReleased)
        {
            return;
        }

        this.hasBeenReleased = true;

        if (this.isBoundToGlobalSlots)
        {
            if (this.bindsUnitOfWork)
            {
                resetGlobalUnitOfWorkEngine();
            }

            resetGlobalDatabaseManager();
        }
    }

    private trackConnection(connection: FakeDriverConnection, target: { readonly connectionName: string; readonly side: ConnectionSide }): void
    {
        const tracked: TrackedConnection = {
            connection: connection,
            connectionName: target.connectionName,
            side: target.side,
            connectionNumber: this.trackedConnections.length + 1,
        };

        if (this.defaultResult !== null)
        {
            connection.scriptDefaultResult(this.defaultResult);
        }

        if (this.answeringLayer !== null)
        {
            connection.scriptFallbackResult(this.answeringLayer);
        }

        for (const prepare of this.connectionPreparers)
        {
            prepare(connection, FakeDatabase.factsOf(tracked));
        }

        this.trackedConnections.push(tracked);
        this.openedConnections.push(connection);
        this.connectionsBySide.get(tracked.side)?.push(connection);
    }

    private static factsOf(tracked: TrackedConnection): OpenedFakeConnection
    {
        return { connectionName: tracked.connectionName, side: tracked.side, connectionNumber: tracked.connectionNumber };
    }

    private static matchesFilter(tracked: TrackedConnection, filter: RecordedStatementFilter): boolean
    {
        return (filter.side === undefined || tracked.side === filter.side)
            && (filter.connectionName === undefined || tracked.connectionName === filter.connectionName);
    }

    /**
     * Refuses options that would contradict each other, so nothing is
     * dropped without a word: a suite's own `connections` or `default`
     * states them whole.
     */
    private static refuseConflictingOptions(options: FakeDatabaseOptions): void
    {
        const ownConfig = options.databaseConfig ?? {};

        const shapesGeneratedConnections = options.withReadReplica !== undefined
            || options.primaryOverrides !== undefined
            || options.extraConnections !== undefined;

        if (ownConfig.connections !== undefined && shapesGeneratedConnections)
        {
            throw new Error(
                "FakeDatabase: withReadReplica, primaryOverrides and extraConnections shape the generated connections, "
                + "so none can stand beside databaseConfig.connections."
            );
        }

        if (ownConfig.default !== undefined && options.defaultConnection !== undefined)
        {
            throw new Error("FakeDatabase: defaultConnection and databaseConfig.default name the same setting; give one.");
        }

    }

    private static buildConfig(options: FakeDatabaseOptions): DatabaseConfigShape
    {
        return {
            default: options.defaultConnection === undefined ? "primary" : options.defaultConnection,
            bootCheck: "off",
            connections: {
                primary: {
                    driver: "postgres",
                    host: "primary.internal",
                    database: "app_db",
                    username: "app_user",
                    ...(options.withReadReplica === true ? { read: { host: "replica.internal" } } : {}),
                    ...options.primaryOverrides,
                },
                ...options.extraConnections,
            },
            ...options.databaseConfig,
        };
    }
}
