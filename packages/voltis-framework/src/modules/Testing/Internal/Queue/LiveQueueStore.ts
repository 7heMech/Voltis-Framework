import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { DatabaseQueueDriver } from "@voltis/modules/Queue/Drivers/Database/DatabaseQueueDriver";
import { QueueTableInstaller } from "@voltis/modules/Queue/Drivers/Database/QueueTableInstaller";
import { QueueTables } from "@voltis/modules/Queue/Drivers/Database/QueueTables";
import type { QueueTableKey, ResolvedQueueTableNames } from "@voltis/modules/Queue/Drivers/Database/Types/QueueTableKey";
import { DatabaseJobHistory } from "@voltis/modules/Queue/History/DatabaseJobHistory";
import type { QueueTableNames } from "@voltis/modules/Queue/Config/QueueConfig";
import type { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { wireLiveManager } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import type { LiveManagerOptions } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/** Which of the queue's four tables a read names. */
export type LiveQueueTable = QueueTableKey;

export type LiveQueueStoreOptions = {
    /** One per file, so `pg_stat_activity` can be read for exactly this store's backends. */
    readonly applicationName: string;

    /** The queue connection's name, as a driver reports it; `database` by default. */
    readonly queueConnectionName?: string;

    /** The configured table names; the defaults when absent. */
    readonly tableNames?: QueueTableNames;

    /** Whether finished jobs are kept in their table; `true` by default, as the shipped config does. */
    readonly keepsFinishedJobs?: boolean;

    /** Merged over the harness's connection entry: pool sizes, timeouts. */
    readonly connectionOverrides?: LiveManagerOptions["connectionOverrides"];
};

/**
 * The queue's tables in one live test file's schema, with the pieces the queue
 * builds over them, so a live queue suite states its scenario rather than
 * its wiring: the database driver, the job history and the table
 * installer, each built as `QueueManager` builds them, over a database
 * manager on the harness's coordinates.
 *
 * `open()` installs the tables, unqualified, so they land in the file's
 * schema, the first on its search path. It binds a test logger first when
 * none is bound, since the database manager logs and a live file is run on
 * its own as often as in its tier. `empty()` clears all four between
 * cases. `close()` shuts the database manager down, so a file that forgot
 * it would leave its pool's backends on the server.
 *
 * Reads go through the harness's own admin connection, by the table's
 * qualified name, so a case reads what is stored, never what the driver
 * under test says it stored.
 */
export class LiveQueueStore
{
    public static readonly displayName: string = "LiveQueueStore";

    /** The queue connection's name when a store is not given one. */
    public static readonly DEFAULT_QUEUE_CONNECTION_NAME: string = "database";

    /** The database connection every store's manager declares, its default. */
    public static readonly DATABASE_CONNECTION_NAME: string = "primary";

    private constructor(
        private readonly harness: LiveDatabaseHarness,
        public readonly manager: DatabaseManager,
        public readonly container: ServiceContainer,
        public readonly names: ResolvedQueueTableNames,
        public readonly queueConnectionName: string,
        public readonly driver: DatabaseQueueDriver,
        public readonly history: DatabaseJobHistory,
        public readonly installer: QueueTableInstaller
    ) {}

    /** Wires a manager over the harness, builds the queue's pieces over it, and installs the tables. */
    public static async open(harness: LiveDatabaseHarness, options: LiveQueueStoreOptions): Promise<LiveQueueStore>
    {
        ensureTestLoggerBootstrapped();

        const { manager, container } = wireLiveManager(harness, {
            applicationName: options.applicationName,
            withEncryption: false,
            ...(options.connectionOverrides === undefined ? {} : { connectionOverrides: options.connectionOverrides }),
        });
        const names = QueueTables.resolveNames(options.tableNames);
        const queueConnectionName = options.queueConnectionName ?? LiveQueueStore.DEFAULT_QUEUE_CONNECTION_NAME;
        const connection = manager.connection(LiveQueueStore.DATABASE_CONNECTION_NAME);
        const store = new LiveQueueStore(
            harness,
            manager,
            container,
            names,
            queueConnectionName,
            LiveQueueStore.driverOver(manager, connection, queueConnectionName, names, options.keepsFinishedJobs ?? true),
            new DatabaseJobHistory(connection, names),
            new QueueTableInstaller(queueConnectionName, connection, names)
        );

        try
        {
            await store.installer.install();
        }
        catch (installFailure)
        {
            await manager.shutdown();

            throw installFailure;
        }

        return store;
    }

    /** The database connection the queue's pieces run on. */
    public get connection(): DatabaseConnection
    {
        return this.manager.connection(LiveQueueStore.DATABASE_CONNECTION_NAME);
    }

    /**
     * A second driver over the same tables and connection, as another
     * worker's would be, with finished jobs kept or not.
     */
    public anotherDriver(options: { readonly keepsFinishedJobs: boolean } = { keepsFinishedJobs: true }): DatabaseQueueDriver
    {
        return LiveQueueStore.driverOver(this.manager, this.connection, this.queueConnectionName, this.names, options.keepsFinishedJobs);
    }

    /** The table's name qualified by the test file's schema, quoted, for a hand-written statement. */
    public qualifiedName(table: LiveQueueTable): string
    {
        return `"${this.harness.schemaName}"."${this.names[table]}"`;
    }

    /** Every row of `table`, read through the admin connection, ordered by `orderBy` (a column list). */
    public async rowsOf(table: LiveQueueTable, orderBy: string): Promise<readonly Readonly<Record<string, unknown>>[]>
    {
        const result = await this.harness.adminExecute(`select * from ${this.qualifiedName(table)} order by ${orderBy}`);

        return result.rows;
    }

    /** How many rows `table` holds. */
    public async countOf(table: LiveQueueTable): Promise<number>
    {
        const result = await this.harness.adminExecute(`select count(*)::int as row_count from ${this.qualifiedName(table)}`);
        const rowCount: unknown = result.rows[0]?.["row_count"];

        if (typeof rowCount !== "number")
        {
            throw new Error(`Counting the rows of ${this.qualifiedName(table)} returned no count.`);
        }

        return rowCount;
    }

    /** Empties all four tables, between cases. */
    public async empty(): Promise<void>
    {
        const tables = (["jobs", "failed", "finished", "schedules"] as const).map((table) => this.qualifiedName(table));

        await this.harness.adminExecuteRaw(`truncate ${tables.join(", ")}`);
    }

    /** Shuts the database manager down, closing its pool. */
    public async close(): Promise<void>
    {
        await this.manager.shutdown();
    }

    private static driverOver(
        manager: DatabaseManager,
        connection: DatabaseConnection,
        queueConnectionName: string,
        names: ResolvedQueueTableNames,
        keepsFinishedJobs: boolean
    ): DatabaseQueueDriver
    {
        return new DatabaseQueueDriver(
            queueConnectionName,
            LiveQueueStore.DATABASE_CONNECTION_NAME,
            connection,
            names,
            keepsFinishedJobs,
            () => manager.standaloneConnectionTargetFor(LiveQueueStore.DATABASE_CONNECTION_NAME)
        );
    }
}
