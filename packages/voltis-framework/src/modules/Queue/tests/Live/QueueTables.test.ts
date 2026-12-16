import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { ConnectionFailedError } from "#voltis/modules/Database/Errors/ConnectionFailedError";
import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { DatabaseQueueDriver } from "#voltis/modules/Queue/Drivers/Database/DatabaseQueueDriver";
import { QueueSchemaSql } from "#voltis/modules/Queue/Drivers/Database/QueueSchemaSql";
import { QueueTableInstaller } from "#voltis/modules/Queue/Drivers/Database/QueueTableInstaller";
import { QueueTables } from "#voltis/modules/Queue/Drivers/Database/QueueTables";
import type { QueueTableKey, ResolvedQueueTableNames } from "#voltis/modules/Queue/Drivers/Database/Types/QueueTableKey";
import { JobFailureKind } from "#voltis/modules/Queue/Enums/JobFailureKind";
import { QueueError } from "#voltis/modules/Queue/Errors/QueueError";
import { QueueTableMismatchError } from "#voltis/modules/Queue/Errors/QueueTableMismatchError";
import { QueueTablesMissingError } from "#voltis/modules/Queue/Errors/QueueTablesMissingError";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { wireLiveManager } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import type { LiveManagerOptions } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { LiveQueueStore } from "#voltis/modules/Testing/Internal/Queue/LiveQueueStore";
import { TestJobEnvelopes } from "#voltis/modules/Testing/Internal/Queue/TestJobEnvelopes";

/**
 * The queue's tables on a real server: what `QueueTableInstaller`
 * creates (the work behind `queue:install-tables`), and what
 * `DatabaseQueueDriver.requireReady()` asks of them before a worker
 * starts.
 *
 * - **The install is safe to run again**, on a live system, and creates
 *   all four tables at once or none: its statements run as one.
 * - **It never takes over a table it did not make.** A table under one
 *   of the queue's names that lacks the queue's columns (usually an
 *   app's own `jobs`) is refused, naming the setting that gives the
 *   queue another name, and nothing is created or changed.
 * - **The names are the app's.** Custom names, names that need quoting
 *   and names at the length limit install whole, indexes included.
 * - **`requireReady()` names what is wrong**: the tables that are
 *   absent and the command that creates them, or the table that is not
 *   the queue's and its setting. `finished_jobs` is required only while
 *   finished jobs are kept, and a server it cannot reach is reported as
 *   the Database module reports it, never as a missing table.
 *
 * The `queue:install-tables` command itself (`--print`, `--connection`)
 * is tested with the other queue commands.
 *
 * Runs only under the open gate (`bun run test:queue:live`).
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "queue_tables" });

/** A port nothing listens on, so a connection to it is refused at once. */
const REFUSED_PORT = 1;

/** Short, so a refused connection is not retried for the default ten seconds. */
const REFUSED_ACQUIRE_TIMEOUT_MS = 2_000;

/**
 * The longest table name the queue allows: its longest index suffix,
 * `_queue_available_idx`, takes the rest of the 63 bytes Postgres keeps
 * of an identifier.
 */
const LONGEST_TABLE_NAME_LENGTH = 43;

const TABLE_KEYS: readonly QueueTableKey[] = ["jobs", "failed", "finished", "schedules"];

let store: LiveQueueStore | null = null;

function openStore(): LiveQueueStore
{
    if (store === null)
    {
        throw new Error("The live queue store was not opened: the gate is closed or beforeAll failed.");
    }

    return store;
}

/** Four table names under one prefix, so each case's tables are its own. */
function namesWithPrefix(prefix: string): ResolvedQueueTableNames
{
    return {
        jobs: `${prefix}_jobs`,
        failed: `${prefix}_failed_jobs`,
        finished: `${prefix}_finished_jobs`,
        schedules: `${prefix}_job_schedules`,
    };
}

/** `tableNames`, each named with the test file's schema, as an install report names a table. */
function inFileSchema(tableNames: readonly string[]): readonly string[]
{
    return tableNames.map((tableName) => `${harness.schemaName}.${tableName}`);
}

/** An installer over the file's store connection, as `QueueManager.tableInstallerFor()` builds one. */
function installerOver(names: ResolvedQueueTableNames, queueConnectionName: string = "database"): QueueTableInstaller
{
    return new QueueTableInstaller(queueConnectionName, openStore().connection, names);
}

/** Whether a relation of `tableName` exists in the test file's own schema. */
async function existsInFileSchema(tableName: string): Promise<boolean>
{
    const result = await harness.adminExecute("select to_regclass($1)::text as found", [harness.qualifiedName(tableName)]);

    return result.rows[0]?.["found"] !== null;
}

/** A table's columns in the order they were created. */
async function columnsOf(tableName: string, schemaName: string = harness.schemaName): Promise<readonly string[]>
{
    const result = await harness.adminExecute(
        "select attname::text as name from pg_attribute where attrelid = to_regclass($1) and attnum > 0 and not attisdropped order by attnum",
        [harness.qualifiedName(tableName, schemaName)]
    );

    return result.rows.map((row) => String(row["name"]));
}

/** A table's index names, sorted, read from the catalogue exactly as Postgres keeps them. */
async function indexNamesOf(tableName: string): Promise<readonly string[]>
{
    const result = await harness.adminExecute(
        "select indexname::text as name from pg_indexes where schemaname = $1 and tablename = $2",
        [harness.schemaName, tableName]
    );

    return result.rows.map((row) => String(row["name"])).toSorted();
}

/** The indexes the install makes for each table, its primary key's among them. */
function expectedIndexNamesOf(names: ResolvedQueueTableNames): Readonly<Record<QueueTableKey, readonly string[]>>
{
    return {
        jobs: [`${names.jobs}_available_idx`, `${names.jobs}_pkey`, `${names.jobs}_queue_available_idx`].toSorted(),
        failed: [`${names.failed}_failed_at_idx`, `${names.failed}_kind_failed_at_idx`, `${names.failed}_pkey`].toSorted(),
        finished: [`${names.finished}_finished_at_idx`, `${names.finished}_pkey`].toSorted(),
        schedules: [`${names.schedules}_pkey`],
    };
}

/** Every table's columns and indexes, for comparing the catalogue before and after an install. */
async function catalogueOf(names: ResolvedQueueTableNames): Promise<Readonly<Record<QueueTableKey, unknown>>>
{
    const catalogue: Record<string, unknown> = {};

    for (const tableKey of TABLE_KEYS)
    {
        catalogue[tableKey] = { columns: await columnsOf(names[tableKey]), indexes: await indexNamesOf(names[tableKey]) };
    }

    return catalogue as Readonly<Record<QueueTableKey, unknown>>;
}

/** An app's own table under `tableName`: an id and a title, holding one row. */
async function createAppTable(tableName: string, schemaName: string = harness.schemaName): Promise<void>
{
    await harness.adminExecuteRaw(
        `create table ${harness.qualifiedName(tableName, schemaName)} (id bigint primary key, title text);` +
        `insert into ${harness.qualifiedName(tableName, schemaName)} (id, title) values (1, 'the app''s own row');`
    );
}

async function appRowsOf(tableName: string, schemaName: string = harness.schemaName): Promise<readonly unknown[]>
{
    return (await harness.adminExecute(`select id::int as id, title from ${harness.qualifiedName(tableName, schemaName)} order by id`)).rows;
}

/** A store whose database connection cannot be reached, by the options given. */
function refusedConnectionOverrides(): NonNullable<LiveManagerOptions["connectionOverrides"]>
{
    return { port: REFUSED_PORT, pool: { acquireTimeoutMs: REFUSED_ACQUIRE_TIMEOUT_MS } };
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    store = await LiveQueueStore.open(harness, { applicationName: "voltis-live-queue-tables" });
});

afterAll(async () =>
{
    await store?.close();
    await harness.stop();
});

describe("install(): the four tables, made at once and safe to make again", () =>
{
    liveTest("creates the four tables with the queue's columns and indexes, reporting each as created", async () =>
    {
        const names = namesWithPrefix("fresh");
        const report = await installerOver(names).install();

        expect(report).toEqual({ createdTables: inFileSchema(Object.values(names)), existingTables: [] });

        const expectedIndexes = expectedIndexNamesOf(names);

        for (const tableKey of TABLE_KEYS)
        {
            expect({ tableKey: tableKey, columns: await columnsOf(names[tableKey]) })
                .toEqual({ tableKey: tableKey, columns: QueueSchemaSql.columnNamesOf(tableKey) });
            expect({ tableKey: tableKey, indexes: await indexNamesOf(names[tableKey]) })
                .toEqual({ tableKey: tableKey, indexes: expectedIndexes[tableKey] });
        }
    });

    liveTest("run again, it creates nothing, changes no column or index, keeps every row, and reports all four as existing", async () =>
    {
        const names = namesWithPrefix("again");
        const installer = installerOver(names);

        await installer.install();

        const queueStore = await LiveQueueStore.open(harness, { applicationName: "voltis-live-queue-tables-again", tableNames: names });

        try
        {
            await queueStore.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));

            const catalogueBefore = await catalogueOf(names);
            const report = await installer.install();

            expect(report).toEqual({ createdTables: [], existingTables: inFileSchema(Object.values(names)) });
            expect(await catalogueOf(names)).toEqual(catalogueBefore);
            expect(await queueStore.countOf("jobs")).toBe(1);
        }
        finally
        {
            await queueStore.close();
        }
    });

    liveTest("a table missing since the last install is created again beside the ones still there, which are reported as existing", async () =>
    {
        const names = namesWithPrefix("partial");

        await installerOver(names).install();
        await harness.adminExecuteRaw(`drop table ${harness.qualifiedName(names.schedules)}`);

        expect(await installerOver(names).install()).toEqual({
            createdTables: inFileSchema([names.schedules]),
            existingTables: inFileSchema([names.jobs, names.failed, names.finished]),
        });
        expect(await existsInFileSchema(names.schedules)).toBe(true);
    });

    liveTest("schemaSql() is exactly QueueSchemaSql.render() of the installer's names, which is what --print shows", async () =>
    {
        const names = namesWithPrefix("printed");

        expect(installerOver(names).schemaSql()).toBe(QueueSchemaSql.render(names));
        expect(installerOver(QueueTables.DEFAULT_NAMES).schemaSql()).toBe(QueueSchemaSql.render(QueueTables.DEFAULT_NAMES));

        // The custom names, and never the defaults, are the ones written.
        expect(installerOver(names).schemaSql()).toContain('create table if not exists "printed_jobs" (');
        expect(installerOver(names).schemaSql()).not.toContain('"jobs"');
    });

    liveTest("a statement failing partway leaves nothing made: the tables created before it are rolled back with it", async () =>
    {
        // A domain is a type, not a relation, so the install sees no table
        // of the name; creating the table then fails, since its row type
        // would take the domain's name. The jobs and failed_jobs tables
        // come first in the SQL.
        const names = namesWithPrefix("atomic");

        await harness.adminExecuteRaw(`create domain ${harness.qualifiedName(names.finished)} as integer`);

        const failure = await FailureCapture.rejection(async () => await installerOver(names).install(), QueryExecutionError);

        expect(failure.sqlState).toBe("42710");

        for (const tableKey of TABLE_KEYS.filter((key) => key !== "finished"))
        {
            expect({ tableKey: tableKey, exists: await existsInFileSchema(names[tableKey]) }).toEqual({ tableKey: tableKey, exists: false });
        }
    });
});

describe("the app's own names: custom, quoted and at the length limit", () =>
{
    liveTest("names that need quoting keep their case, and nothing is made under the lowercased names", async () =>
    {
        const names = { jobs: "Queue_Jobs_2", failed: "Queue_Failed_2", finished: "Queue_Finished_2", schedules: "Queue_Schedules_2" };

        await installerOver(names).install();

        for (const tableKey of TABLE_KEYS)
        {
            expect(await existsInFileSchema(names[tableKey])).toBe(true);
            expect(await existsInFileSchema(names[tableKey].toLowerCase())).toBe(false);
        }

        expect(await indexNamesOf(names.jobs)).toEqual(expectedIndexNamesOf(names).jobs);

        // Looked for by their quoted names, they are found again as they were made.
        expect(await installerOver(names).install()).toEqual({ createdTables: [], existingTables: inFileSchema(Object.values(names)) });
    });

    liveTest("names at the 43-character limit install whole: every index name fits in the 63 bytes Postgres keeps, so none is cut", async () =>
    {
        const names = {
            jobs: `lj_${"j".repeat(LONGEST_TABLE_NAME_LENGTH - 3)}`,
            failed: `lf_${"f".repeat(LONGEST_TABLE_NAME_LENGTH - 3)}`,
            finished: `ld_${"d".repeat(LONGEST_TABLE_NAME_LENGTH - 3)}`,
            schedules: `ls_${"s".repeat(LONGEST_TABLE_NAME_LENGTH - 3)}`,
        };

        expect(Object.values(names).map((tableName) => tableName.length)).toEqual([43, 43, 43, 43]);
        expect(`${names.jobs}_queue_available_idx`).toHaveLength(63);

        await installerOver(names).install();

        const expectedIndexes = expectedIndexNamesOf(names);

        for (const tableKey of TABLE_KEYS)
        {
            expect(await indexNamesOf(names[tableKey])).toEqual(expectedIndexes[tableKey]);
        }
    });

    liveTest("the driver works over tables installed under custom names: a job is pushed, held, finished and failed there", async () =>
    {
        const names = namesWithPrefix("custom");
        const queueStore = await LiveQueueStore.open(harness, { applicationName: "voltis-live-queue-tables-custom", tableNames: names });

        try
        {
            const driver = queueStore.driver;
            const lease = Duration.ofSeconds(60);

            await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));
            await driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(2) }));

            const first = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "custom-worker", lease));
            const second = TestJobEnvelopes.reservationOf(await driver.reserve({ kind: "every-queue" }, "custom-worker", lease));

            expect(await driver.finish(first.lease, { durationMs: 5 })).toBe("settled");
            expect(await driver.fail(second.lease, {
                kind: JobFailureKind.Failed,
                errorClass: "CustomTableError",
                errorMessage: "failed under a custom name",
                countAttempt: true,
                errorStack: null,
            })).toBe("settled");
            expect(await driver.beginSchedule(TestJobEnvelopes.scheduledRunClaim({
                taskKey: "custom-task",
                dueAt: Instant.fromIso("2026-11-10T12:00:00.000Z"),
            }))).toBe("begun");

            expect({
                jobs: await queueStore.countOf("jobs"),
                finished: await queueStore.countOf("finished"),
                failed: await queueStore.countOf("failed"),
                schedules: await queueStore.countOf("schedules"),
            }).toEqual({ jobs: 0, finished: 1, failed: 1, schedules: 1 });
            expect(await existsInFileSchema("custom_jobs")).toBe(true);
        }
        finally
        {
            await queueStore.close();
        }
    });
});

describe("install(): a table the queue did not make is never taken over", () =>
{
    liveTest.each([...TABLE_KEYS])("an app's own table under the %s name is refused, naming it, its missing columns and the setting, and nothing is created or changed", async (tableKey) =>
    {
        const names = namesWithPrefix(`foreign_${tableKey}`);

        await createAppTable(names[tableKey]);

        const failure = await FailureCapture.rejection(
            async () => await installerOver(names, "reports").install(),
            QueueTableMismatchError
        );

        expect(failure.code).toBe("queue-table-mismatch");
        expect(failure.connectionName).toBe("reports");
        expect(failure.tableName).toBe(names[tableKey]);
        expect(failure.missingColumns).toEqual(QueueSchemaSql.columnNamesOf(tableKey).filter((columnName) => columnName !== "id"));
        expect(failure.message).toContain("Nothing was changed.");
        expect(failure.schemaName).toBe(harness.schemaName);
        expect(failure.message).toContain(`give queue connection 'reports' another table with the setting queue.connections.reports.tables.${tableKey},`);
        expect(failure.message).toContain(`or drop '${harness.schemaName}.${names[tableKey]}'`);

        for (const otherKey of TABLE_KEYS.filter((key) => key !== tableKey))
        {
            expect({ tableKey: otherKey, exists: await existsInFileSchema(names[otherKey]) }).toEqual({ tableKey: otherKey, exists: false });
        }

        expect(await columnsOf(names[tableKey])).toEqual(["id", "title"]);
        expect(await appRowsOf(names[tableKey])).toEqual([{ id: 1, title: "the app's own row" }]);
    });

    liveTest("a queue table missing one column, as an older install's might, is refused naming only that column", async () =>
    {
        const names = namesWithPrefix("older");

        await installerOver(names).install();
        await harness.adminExecuteRaw(`alter table ${harness.qualifiedName(names.jobs)} drop column wait_ms`);

        const failure = await FailureCapture.rejection(async () => await installerOver(names).install(), QueueTableMismatchError);

        expect(failure.tableName).toBe(names.jobs);
        expect(failure.missingColumns).toEqual(["wait_ms"]);
    });

    liveTest("a queue table with a column of the app's own added is still the queue's: the install goes on, and the driver works over it", async () =>
    {
        const names = namesWithPrefix("extended");

        await installerOver(names).install();
        await harness.adminExecuteRaw(`alter table ${harness.qualifiedName(names.jobs)} add column tenant text`);

        expect(await installerOver(names).install()).toEqual({ createdTables: [], existingTables: inFileSchema(Object.values(names)) });

        const queueStore = await LiveQueueStore.open(harness, { applicationName: "voltis-live-queue-tables-extended", tableNames: names });

        try
        {
            await queueStore.driver.requireReady();
            await queueStore.driver.push(TestJobEnvelopes.of({ id: TestJobEnvelopes.idAt(1) }));

            expect(await queueStore.countOf("jobs")).toBe(1);
        }
        finally
        {
            await queueStore.close();
        }
    });

    liveTest("an app's table of the name in a later schema on the search path is refused too, naming that schema: a queue table made in the first schema would hide it from every unqualified query", async () =>
    {
        const appSchema = harness.extraSchemaName("app");
        const names = namesWithPrefix("shadow");
        const { manager } = wireLiveManager(harness, {
            applicationName: "voltis-live-queue-tables-shadow",
            withEncryption: false,
            connectionOverrides: { searchPath: [harness.schemaName, appSchema] },
        });

        await harness.adminExecuteRaw(`create schema ${QueueSchemaSql.quoteIdentifier(appSchema)}`);
        await createAppTable(names.jobs, appSchema);

        try
        {
            const installer = new QueueTableInstaller("database", manager.connection(LiveQueueStore.DATABASE_CONNECTION_NAME), names);
            const failure = await FailureCapture.rejection(async () => await installer.install(), QueueTableMismatchError);

            expect([failure.schemaName, failure.tableName]).toEqual([appSchema, names.jobs]);
            expect(failure.message).toContain(
                `It is in schema '${appSchema}', which the search path reaches after '${harness.schemaName}', where ` +
                "'bun voltis queue:install-tables --connection=database' creates tables, so it creates none"
            );
            expect(failure.message).toContain(`or drop '${appSchema}.${names.jobs}'`);
            expect(await existsInFileSchema(names.jobs)).toBe(false);
            expect(await appRowsOf(names.jobs, appSchema)).toEqual([{ id: 1, title: "the app's own row" }]);
        }
        finally
        {
            await manager.shutdown();
        }
    });

    // Regression: an install ran `create table if not exists` for every
    // table, so over tables installed in a later schema it made empty ones
    // in the first, and the queue's statements moved to the empty ones.
    liveTest("queue tables installed in a later schema on the search path are kept: an install creates none in the first schema, and reports them in theirs", async () =>
    {
        const laterSchema = harness.extraSchemaName("installed");
        const names = namesWithPrefix("kept");
        const laterOnly = wireLiveManager(harness, {
            applicationName: "voltis-live-queue-tables-kept-a",
            withEncryption: false,
            connectionOverrides: { searchPath: [laterSchema] },
        });
        const bothSchemas = wireLiveManager(harness, {
            applicationName: "voltis-live-queue-tables-kept-b",
            withEncryption: false,
            connectionOverrides: { searchPath: [harness.schemaName, laterSchema] },
        });

        await harness.adminExecuteRaw(`create schema ${QueueSchemaSql.quoteIdentifier(laterSchema)}`);

        try
        {
            await new QueueTableInstaller("database", laterOnly.manager.connection(LiveQueueStore.DATABASE_CONNECTION_NAME), names).install();

            const report = await new QueueTableInstaller("database", bothSchemas.manager.connection(LiveQueueStore.DATABASE_CONNECTION_NAME), names).install();

            expect(report).toEqual({ createdTables: [], existingTables: Object.values(names).map((tableName) => `${laterSchema}.${tableName}`) });

            for (const tableKey of TABLE_KEYS)
            {
                expect({ tableKey: tableKey, inFileSchema: await existsInFileSchema(names[tableKey]) }).toEqual({ tableKey: tableKey, inFileSchema: false });
            }
        }
        finally
        {
            await laterOnly.manager.shutdown();
            await bothSchemas.manager.shutdown();
        }
    });
});

describe("requireReady(): what a worker asks of the tables before it starts", () =>
{
    async function readinessStore(prefix: string, queueConnectionName: string = "reports"): Promise<LiveQueueStore>
    {
        return await LiveQueueStore.open(harness, {
            applicationName: `voltis-live-queue-tables-${prefix}`,
            queueConnectionName: queueConnectionName,
            tableNames: namesWithPrefix(prefix),
        });
    }

    async function withReadinessStore(prefix: string, work: (readiness: LiveQueueStore) => Promise<void>): Promise<void>
    {
        const readiness = await readinessStore(prefix);

        try
        {
            await work(readiness);
        }
        finally
        {
            await readiness.close();
        }
    }

    liveTest("resolves when every table is installed", async () =>
    {
        await withReadinessStore("ready", async (readiness) =>
        {
            await readiness.driver.requireReady();
            await readiness.anotherDriver({ keepsFinishedJobs: false }).requireReady();
        });
    });

    liveTest("names only the absent tables, the connection, and the command that creates them", async () =>
    {
        await withReadinessStore("absent", async (readiness) =>
        {
            await harness.adminExecuteRaw(`drop table ${harness.qualifiedName(readiness.names.failed)}; drop table ${harness.qualifiedName(readiness.names.schedules)}`);

            const failure = await FailureCapture.rejection(async () => await readiness.driver.requireReady(), QueueTablesMissingError);

            expect(failure.code).toBe("queue-tables-missing");
            expect(failure.connectionName).toBe("reports");
            expect(failure.tableNames).toEqual([readiness.names.failed, readiness.names.schedules]);
            expect(failure.message).toContain(
                "Create them with 'queue:install-tables --connection=reports', adding '--print' to see the SQL."
            );
        });
    });

    liveTest("a table that is not the queue's is named, with its setting, before any absent one, since installing would not fix it", async () =>
    {
        await withReadinessStore("foreign", async (readiness) =>
        {
            await harness.adminExecuteRaw(`drop table ${harness.qualifiedName(readiness.names.jobs)}; drop table ${harness.qualifiedName(readiness.names.failed)}`);
            await createAppTable(readiness.names.failed);

            const failure = await FailureCapture.rejection(async () => await readiness.driver.requireReady(), QueueTableMismatchError);

            expect(failure.code).toBe("queue-table-mismatch");
            expect(failure.tableName).toBe(readiness.names.failed);
            expect(failure.message).toContain("queue.connections.reports.tables.failed,");
        });
    });

    liveTest("finished_jobs is required while finished jobs are kept, and not when they are off, absent or not the queue's", async () =>
    {
        await withReadinessStore("finished", async (readiness) =>
        {
            const driverWithoutFinishedJobs = readiness.anotherDriver({ keepsFinishedJobs: false });

            await harness.adminExecuteRaw(`drop table ${harness.qualifiedName(readiness.names.finished)}`);

            const missing = await FailureCapture.rejection(async () => await readiness.driver.requireReady(), QueueTablesMissingError);

            expect(missing.tableNames).toEqual([readiness.names.finished]);
            await driverWithoutFinishedJobs.requireReady();

            await createAppTable(readiness.names.finished);

            const mismatched = await FailureCapture.rejection(async () => await readiness.driver.requireReady(), QueueTableMismatchError);

            expect(mismatched.tableName).toBe(readiness.names.finished);
            await driverWithoutFinishedJobs.requireReady();
        });
    });

    liveTest("reads the write side, so a read side that cannot be reached, as a lagging or lost replica, cannot fail it", async () =>
    {
        const names = namesWithPrefix("write_side");

        await installerOver(names).install();

        const { manager } = wireLiveManager(harness, {
            applicationName: "voltis-live-queue-tables-write-side",
            withEncryption: false,
            connectionOverrides: { read: refusedConnectionOverrides() },
        });

        try
        {
            const connection = manager.connection(LiveQueueStore.DATABASE_CONNECTION_NAME);
            const driver = new DatabaseQueueDriver("database", LiveQueueStore.DATABASE_CONNECTION_NAME, connection, names, true, () =>
                manager.standaloneConnectionTargetFor(LiveQueueStore.DATABASE_CONNECTION_NAME));

            await driver.requireReady();
            expect(await new QueueTableInstaller("database", connection, names).install())
                .toEqual({ createdTables: [], existingTables: inFileSchema(Object.values(names)) });
        }
        finally
        {
            await manager.shutdown();
        }
    });

    liveTest("a server it cannot reach is reported as the Database module reports it, never as missing tables", async () =>
    {
        const { manager } = wireLiveManager(harness, {
            applicationName: "voltis-live-queue-tables-refused",
            withEncryption: false,
            connectionOverrides: refusedConnectionOverrides(),
        });

        try
        {
            const connection = manager.connection(LiveQueueStore.DATABASE_CONNECTION_NAME);
            const driver = new DatabaseQueueDriver("database", LiveQueueStore.DATABASE_CONNECTION_NAME, connection, QueueTables.DEFAULT_NAMES, true, () =>
                manager.standaloneConnectionTargetFor(LiveQueueStore.DATABASE_CONNECTION_NAME));
            const failure = await FailureCapture.rejection(async () => await driver.requireReady(), ConnectionFailedError);

            expect(failure).toBeInstanceOf(DatabaseError);
            expect(failure).not.toBeInstanceOf(QueueError);
            expect(failure.message).toContain(`@localhost:${REFUSED_PORT}/voltis_test`);
        }
        finally
        {
            await manager.shutdown();
        }
    });

    liveTest("an install over a server it cannot reach fails the same way: a store over a refused port cannot open", async () =>
    {
        const failure = await FailureCapture.rejection(
            async () => await LiveQueueStore.open(harness, {
                applicationName: "voltis-live-queue-tables-refused-install",
                connectionOverrides: refusedConnectionOverrides(),
            }),
            ConnectionFailedError
        );

        expect(failure).not.toBeInstanceOf(QueueError);
        expect(failure.message).toContain(`@localhost:${REFUSED_PORT}/voltis_test`);
    });
});
