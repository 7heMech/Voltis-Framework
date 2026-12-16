import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import type { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";
import { DatabaseSessionDriver } from "#voltis/modules/Session/Drivers/Database/DatabaseSessionDriver";
import { SessionTableInstaller } from "#voltis/modules/Session/Drivers/Database/SessionTableInstaller";
import type { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import type { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { wireLiveManager } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/** What a live suite gives to open a session store. */
export type LiveSessionStoreOptions = {
    /** The `application_name` its connections report, so a case can find them on the server. */
    readonly applicationName: string;

    /** The type the table's `user_id` column holds. */
    readonly userIdType: SessionUserIdType;

    /** The table's name. `sessions` when omitted. */
    readonly tableName?: string;
};

/**
 * A session table on real Postgres, installed in the live test file's own
 * schema by the module's own installer, with the database driver over
 * it: what the session's live suites run against. Its rows are read and
 * edited through the harness's admin connection, as an operator or
 * other code would, never through the driver under test.
 */
export class LiveSessionStore
{
    public static readonly displayName: string = "LiveSessionStore";

    /** The database connection the store's manager names, as the app's config would. */
    public static readonly DATABASE_CONNECTION_NAME: string = "primary";

    private constructor(
        private readonly harness: LiveDatabaseHarness,
        public readonly manager: DatabaseManager,
        public readonly container: ServiceContainer,
        public readonly tableName: string,
        public readonly userIdType: SessionUserIdType,
        public readonly driver: DatabaseSessionDriver,
        public readonly installer: SessionTableInstaller
    ) {}

    /** Opens a live manager over the harness's coordinates, installs the table, and builds the driver. */
    public static async open(harness: LiveDatabaseHarness, options: LiveSessionStoreOptions): Promise<LiveSessionStore>
    {
        ensureTestLoggerBootstrapped();

        const { manager, container } = wireLiveManager(harness, { applicationName: options.applicationName, withEncryption: false });
        const tableName = options.tableName ?? "sessions";
        const connection = manager.connection(LiveSessionStore.DATABASE_CONNECTION_NAME);
        const store = new LiveSessionStore(
            harness,
            manager,
            container,
            tableName,
            options.userIdType,
            new DatabaseSessionDriver(connection, tableName, options.userIdType),
            new SessionTableInstaller(connection, tableName, options.userIdType)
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

    public get connection(): DatabaseConnection
    {
        return this.manager.connection(LiveSessionStore.DATABASE_CONNECTION_NAME);
    }

    /** Another driver over the same table and pool, as another request's would be. */
    public anotherDriver(): DatabaseSessionDriver
    {
        return new DatabaseSessionDriver(this.connection, this.tableName, this.userIdType);
    }

    /** The table's name qualified by the test file's schema, for the admin connection's SQL. */
    public qualifiedTable(): string
    {
        return `"${this.harness.schemaName}"."${this.tableName}"`;
    }

    /** Every row as the server holds it, ordered by id, read through the admin connection. */
    public async rows(): Promise<readonly Readonly<Record<string, unknown>>[]>
    {
        return (await this.harness.adminExecute(`select * from ${this.qualifiedTable()} order by id`)).rows;
    }

    /** How many rows the table holds. */
    public async rowCount(): Promise<number>
    {
        const rowCount: unknown = (await this.harness.adminExecute(`select count(*)::int as row_count from ${this.qualifiedTable()}`)).rows[0]?.["row_count"];

        if (typeof rowCount !== "number")
        {
            throw new Error(`Counting the rows of ${this.qualifiedTable()} returned no count.`);
        }

        return rowCount;
    }

    /** Deletes every row, so a case starts from no sessions. */
    public async empty(): Promise<void>
    {
        await this.harness.adminExecuteRaw(`truncate ${this.qualifiedTable()}`);
    }

    public async close(): Promise<void>
    {
        await this.manager.shutdown();
    }
}
