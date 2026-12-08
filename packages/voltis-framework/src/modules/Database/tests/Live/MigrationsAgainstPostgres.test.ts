import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { DatabaseMigrateCommand } from "@voltis/modules/Console/Commands/DatabaseMigrateCommand";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { MigrationRunner } from "@voltis/modules/Database/Migrations/MigrationRunner";
import type { MigrationFile } from "@voltis/modules/Database/Migrations/Types/MigrationFile";
import type { Application } from "@voltis/modules/System/Application";
import { CapturedConsoleStreams } from "@voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";
import { CommandTestRunner } from "@voltis/modules/Testing/Internal/Console/CommandTestRunner";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { waitUntil, withLiveManager } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The runner behind `db:migrate`, the basic migration support the MVP
 * ships, against a real PostgreSQL server. It runs SQL an app wrote
 * against the app's real database, so each guarantee it makes is pinned
 * here: a migration and the row that records it stand or fall together,
 * a migration that fails part-way leaves nothing behind, a recorded
 * migration never runs again, two runs at once run a migration once, and
 * looking for pending migrations writes nothing. The last case runs the
 * command itself over a folder, end to end.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "migrations" });

let applicationRoot: string;

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

afterAll(async () => {
    await harness.stop();
});

beforeEach(async () => {
    applicationRoot = await mkdtemp(joinPath(tmpdir(), "voltis-migrations-live-"));
});

afterEach(async () => {
    await rm(applicationRoot, { recursive: true, force: true });

    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await withConnection("voltis-live-migrations-cleanup", async (connection) =>
    {
        await connection.unsafeRaw(
            "drop table if exists app_migrations_scripts, voltis_live_migration_notes, voltis_live_migration_half, "
            + "voltis_live_migration_counter, voltis_live_migration_events cascade; "
            + "drop function if exists voltis_live_migration_double(integer);"
        );
    });
});

/** One framework connection over the suite database, shut down in `finally`. */
async function withConnection<ReturnType>(
    applicationName: string,
    work: (connection: DatabaseConnection) => Promise<ReturnType>
): Promise<ReturnType>
{
    return await withLiveManager(harness, { applicationName: applicationName, withEncryption: false }, work);
}

/** A migration the runner is handed directly: the runner reads no file, so the path is never used. */
function migrationNamed(name: string, sequenceNumber: number): MigrationFile
{
    return { name: name, sequenceNumber: sequenceNumber, path: `/unused/${name}` };
}

async function recordedNames(connection: DatabaseConnection): Promise<readonly string[]>
{
    const names: string[] = [];

    for (const row of await connection.select<{ name: string }>("select name from app_migrations_scripts order by name"))
    {
        names.push(row.name);
    }

    return names;
}

async function tableExists(connection: DatabaseConnection, tableName: string): Promise<boolean>
{
    const row = await connection.selectOne<{ found: boolean }>("select to_regclass($1::text) is not null as found", [tableName]);

    return row?.found === true;
}

describe("MigrationRunner against voltis_test", () => {
    liveTest("runs each migration with its record, and a second look finds nothing pending", async () => {
        await withConnection("voltis-live-migrations-order", async (connection) =>
        {
            const runner = new MigrationRunner(connection);
            const create = migrationNamed("0001_create_notes.sql", 1);
            const addBody = migrationNamed("0002_add_body.sql", 2);

            await runner.createRecordTable();

            expect(await runner.run(create, "create table voltis_live_migration_notes (id int primary key);")).toEqual({ outcome: "ran" });
            expect(await runner.run(addBody, "alter table voltis_live_migration_notes add column body text not null default '';")).toEqual({ outcome: "ran" });

            await connection.statement("insert into voltis_live_migration_notes (id, body) values (1, 'kept')");

            expect(await recordedNames(connection)).toEqual(["0001_create_notes.sql", "0002_add_body.sql"]);
            expect(await runner.pendingOf([create, addBody])).toEqual([]);
        });
    });

    liveTest("a migration that fails part-way rolls back whole: its first statement's table is gone, and nothing is recorded", async () => {
        await withConnection("voltis-live-migrations-failure", async (connection) =>
        {
            const runner = new MigrationRunner(connection);
            const half = migrationNamed("0001_half.sql", 1);

            await runner.createRecordTable();

            let thrown: unknown = null;

            try
            {
                await runner.run(half, "create table voltis_live_migration_half (id int);\nselect 1 / 0;");
            }
            catch (runError)
            {
                thrown = runError;
            }

            expect(thrown).toBeInstanceOf(QueryExecutionError);
            expect((thrown as QueryExecutionError).message).toContain("division by zero");
            expect(await tableExists(connection, "voltis_live_migration_half")).toBe(false);
            expect(await recordedNames(connection)).toEqual([]);
            expect(await runner.pendingOf([half])).toEqual([half]);
        });
    });

    liveTest("a migration of several statements, one a function with a dollar-quoted body holding semicolons, runs as one migration", async () => {
        await withConnection("voltis-live-migrations-function", async (connection) =>
        {
            const runner = new MigrationRunner(connection);
            const sql = [
                "create function voltis_live_migration_double(value integer) returns integer as $$",
                "begin",
                "    return value * 2;",
                "end;",
                "$$ language plpgsql;",
                "create table voltis_live_migration_notes (id int primary key, doubled int);",
                "insert into voltis_live_migration_notes values (1, voltis_live_migration_double(21));",
            ].join("\n");

            await runner.createRecordTable();
            await runner.run(migrationNamed("0001_function.sql", 1), sql);

            expect(await connection.select("select doubled from voltis_live_migration_notes")).toEqual([{ doubled: 42 }]);
        });
    });

    liveTest("looking for pending migrations on a database with no record table finds every migration pending, and creates nothing", async () => {
        await withConnection("voltis-live-migrations-pending", async (connection) =>
        {
            const migrations = [migrationNamed("0001_a.sql", 1), migrationNamed("0002_b.sql", 2)];

            expect(await new MigrationRunner(connection).pendingOf(migrations)).toEqual(migrations);
            expect(await tableExists(connection, "app_migrations_scripts")).toBe(false);
        });
    });

    liveTest("two runs of one migration at once run it once: the second, started while the first is inside the migration, waits for the record table's lock, then finds it recorded", async () => {
        const firstName = "voltis-live-migrations-concurrent-first";

        await withConnection(firstName, async (firstConnection) =>
        {
            await withConnection("voltis-live-migrations-concurrent-second", async (secondConnection) =>
            {
                const firstRunner = new MigrationRunner(firstConnection);
                const secondRunner = new MigrationRunner(secondConnection);
                const count = migrationNamed("0002_count.sql", 2);
                // The sleep holds the first run's transaction open, so the
                // second starts while the first has not committed.
                const countSql = "insert into voltis_live_migration_counter default values;\nselect pg_sleep(0.3);";

                await firstRunner.createRecordTable();
                await firstRunner.run(migrationNamed("0001_counter.sql", 1), "create table voltis_live_migration_counter (id serial primary key);");

                const firstRun = firstRunner.run(count, countSql);

                await waitUntil(async () =>
                {
                    const sleeping = await secondConnection.select(
                        "select 1 from pg_stat_activity where application_name = $1 and state = 'active' and query like '%pg_sleep%'",
                        [firstName]
                    );

                    return sleeping.length > 0;
                }, "the first run to be inside its migration");

                const secondRun = secondRunner.run(count, countSql);

                expect(await Promise.all([firstRun, secondRun])).toEqual([{ outcome: "ran" }, { outcome: "already-ran" }]);
                expect(await firstConnection.select("select count(*)::int as rows from voltis_live_migration_counter")).toEqual([{ rows: 1 }]);
            });
        });
    });
});

describe("db:migrate against voltis_test", () => {
    liveTest("runs the folder's migrations in order, and a second run says every migration has run", async () => {
        await mkdir(joinPath(applicationRoot, "database/migrations"), { recursive: true });
        await writeFile(
            joinPath(applicationRoot, "database/migrations/0001_create_events.sql"),
            "create table voltis_live_migration_events (id int primary key);",
            "utf-8"
        );
        await writeFile(
            joinPath(applicationRoot, "database/migrations/0002_add_title.sql"),
            "alter table voltis_live_migration_events add column title text;",
            "utf-8"
        );

        await withLiveManager(harness, { applicationName: "voltis-live-migrations-command", withEncryption: false }, async (connection, manager) =>
        {
            const container = createTestServiceContainer();

            container.registerFrameworkSingleton(DatabaseManager as unknown as ServiceConstructor<DatabaseManager>, manager, "DatabaseManager");

            const application = { container: container, applicationBasePath: applicationRoot } as unknown as Application;

            const runOnce = async (): Promise<{ readonly exitCode: number | null; readonly stdout: string }> =>
            {
                const captured = CapturedConsoleStreams.create();
                const command = new DatabaseMigrateCommand();
                const outcome = await CommandTestRunner.run({
                    command: command,
                    commandName: "db:migrate",
                    signature: DatabaseMigrateCommand.signature,
                    values: { "dry-run": false },
                    application: application,
                    io: new ConsoleIo({ verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never }, captured.streams),
                    handle: async (commandInput) => await command.handle(commandInput),
                });

                return { exitCode: outcome.outcome === "exited" ? outcome.exitCode : null, stdout: captured.stdout() };
            };

            const first = await runOnce();

            expect(first.exitCode).toBe(ExitCode.Success);
            expect(first.stdout).toContain("Ran 0001_create_events.sql\nRan 0002_add_title.sql\n");
            expect(first.stdout).toContain("Ran 2 migrations.");
            expect(await recordedNames(connection)).toEqual(["0001_create_events.sql", "0002_add_title.sql"]);

            const second = await runOnce();

            expect(second.exitCode).toBe(ExitCode.Success);
            expect(second.stdout).toContain("Every migration in database/migrations/ has run on this database.");
        });
    });
});
