import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import type { MigrationFile } from "#voltis/modules/Database/Migrations/Types/MigrationFile";
import type { MigrationRunOutcome } from "#voltis/modules/Database/Migrations/Types/MigrationRunOutcome";
import type { RecordedMigrationRow } from "#voltis/modules/Database/Migrations/Types/RecordedMigrationRow";
import type { DatabaseTransaction } from "#voltis/modules/Database/Transactions/DatabaseTransaction";

/**
 * Runs an app's migrations on one database connection, and records each
 * one by its file name in the `app_migrations_scripts` table, so a
 * migration runs once on each database. It is the basic support the MVP
 * ships, plain SQL files run in order, and is replaced when full
 * migrations land.
 *
 * Everything goes to the connection's write side. Each migration runs in
 * a transaction of its own, together with the row that records it, so
 * the migration's changes and its row stand together or neither does.
 * The transaction first locks the record table and checks again that the
 * migration is not recorded: when two runs reach one database at once,
 * the second waits for the first, then finds the migration recorded and
 * runs nothing. A migration must not hold `BEGIN`, `COMMIT` or
 * `ROLLBACK`, which would end the transaction it runs in.
 */
export class MigrationRunner
{
    public static readonly displayName: string = "MigrationRunner";

    /** The table that records the migrations that have run, created in the first schema of the connection's search path. */
    public static readonly RECORD_TABLE_NAME: string = "app_migrations_scripts";

    private static readonly CREATE_RECORD_TABLE_SQL: string =
        `create table if not exists ${MigrationRunner.RECORD_TABLE_NAME} (\n`
        + "    name text primary key,\n"
        + "    ran_at timestamptz(3) not null default now()\n"
        + ")";

    private readonly writeConnection: DatabaseConnection;

    public constructor(connection: DatabaseConnection)
    {
        this.writeConnection = connection.write;
    }

    /**
     * The migrations the record table does not name, in the order given.
     * It only reads: with no record table yet, no migration has run, so
     * every migration is pending.
     */
    public async pendingOf(migrations: readonly MigrationFile[]): Promise<readonly MigrationFile[]>
    {
        const recordedNames = await this.recordedNames();
        const pendingMigrations: MigrationFile[] = [];

        for (const migration of migrations)
        {
            if (recordedNames.has(migration.name) === false)
            {
                pendingMigrations.push(migration);
            }
        }

        return pendingMigrations;
    }

    /** Creates the record table, unless it is there already. */
    public async createRecordTable(): Promise<void>
    {
        await this.writeConnection.statement(MigrationRunner.CREATE_RECORD_TABLE_SQL);
    }

    /**
     * Runs one migration and records it, in one transaction. A migration
     * that fails rolls back with nothing recorded, and its error is thrown
     * as the connection threw it. Call `createRecordTable()` first.
     */
    public async run(migration: MigrationFile, sql: string): Promise<MigrationRunOutcome>
    {
        const runMigrationOnce = async (transaction: DatabaseTransaction): Promise<MigrationRunOutcome> =>
        {
            await transaction.statement(`lock table ${MigrationRunner.RECORD_TABLE_NAME} in exclusive mode`);

            const recorded = await transaction.select<RecordedMigrationRow>(
                `select name from ${MigrationRunner.RECORD_TABLE_NAME} where name = $1`,
                [migration.name]
            );

            if (recorded.length > 0)
            {
                return { outcome: "already-ran" };
            }

            await transaction.unsafeRaw(sql);
            await transaction.statement(`insert into ${MigrationRunner.RECORD_TABLE_NAME} (name) values ($1)`, [migration.name]);

            return { outcome: "ran" };
        };

        return await this.writeConnection.transaction(runMigrationOnce, { retries: 0 });
    }

    private async recordedNames(): Promise<ReadonlySet<string>>
    {
        const recordTable = await this.writeConnection.selectOne<{ readonly found: boolean }>(
            "select to_regclass($1::text) is not null as found",
            [MigrationRunner.RECORD_TABLE_NAME]
        );

        if (recordTable?.found !== true)
        {
            return new Set();
        }

        const recordedNames = new Set<string>();

        for (const row of await this.writeConnection.select<RecordedMigrationRow>(`select name from ${MigrationRunner.RECORD_TABLE_NAME}`))
        {
            recordedNames.add(row.name);
        }

        return recordedNames;
    }
}
