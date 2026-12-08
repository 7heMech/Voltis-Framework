import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { DatabaseMigrateCommand } from "@voltis/modules/Console/Commands/DatabaseMigrateCommand";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { ExitCode } from "@voltis/modules/Console/Types/ExitCode";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { Application } from "@voltis/modules/System/Application";
import { CapturedConsoleStreams } from "@voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";
import { CommandTestRunner } from "@voltis/modules/Testing/Internal/Console/CommandTestRunner";
import type { CommandRunOutcome } from "@voltis/modules/Testing/Internal/Console/CommandTestRunner";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import type { ScriptableQueryResult } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * `db:migrate` over a fake database: every way it stops before a
 * migration runs. The command runs SQL against an app's real database,
 * so whatever it refuses it refuses before it writes anything: no
 * folder, a misnamed migration, a migration it cannot read, or a dry
 * run. File names come from the disk, so they are sanitised before they
 * reach the terminal. Running migrations against a real server is the
 * live tier's (`MigrationsAgainstPostgres`).
 */

ensureTestLoggerBootstrapped();

/** A command's run: how it ended, and what it wrote. */
type MigrateCommandRun = {
    readonly outcome: CommandRunOutcome;
    readonly stdout: string;
    readonly stderr: string;
};

let applicationRoot: string;
let fakeDatabase: FakeDatabase;

beforeEach(async () => {
    applicationRoot = await mkdtemp(joinPath(tmpdir(), "voltis-migrations-command-"));
    fakeDatabase = FakeDatabase.create();
});

afterEach(async () => {
    await fakeDatabase.release();
    await rm(applicationRoot, { recursive: true, force: true });
});

async function writeMigration(fileName: string, contents: string): Promise<void>
{
    const absolutePath = joinPath(applicationRoot, "database/migrations", fileName);

    await mkdir(dirnamePath(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf-8");
}

/** An application stand-in at the temporary root, whose container holds the fake's manager, as a booted app's does. */
function application(): Application
{
    const container = createTestServiceContainer();

    container.registerFrameworkSingleton(
        DatabaseManager as unknown as ServiceConstructor<DatabaseManager>,
        fakeDatabase.manager,
        "DatabaseManager"
    );

    return { container: container, applicationBasePath: applicationRoot } as unknown as Application;
}

/** Answers the record table's lookups as a database where `recordedNames` have run. */
function answerAsRun(recordedNames: readonly string[]): void
{
    const answer = (statement: CompiledStatement): ScriptableQueryResult | null =>
    {
        if (statement.text.includes("to_regclass"))
        {
            return { rows: [{ found: true }], affectedCount: 1 };
        }

        if (statement.text.startsWith("select name from app_migrations_scripts"))
        {
            const rows: { name: string }[] = [];

            for (const name of recordedNames)
            {
                rows.push({ name: name });
            }

            return { rows: rows, affectedCount: rows.length };
        }

        return null;
    };

    fakeDatabase.answerUnmatchedStatementsWith(answer);
}

async function runCommand(applicationUsed: Application | null, values: Record<string, string | boolean> = {}): Promise<MigrateCommandRun>
{
    const captured = CapturedConsoleStreams.create();
    const command = new DatabaseMigrateCommand();
    const outcome = await CommandTestRunner.run({
        command: command,
        commandName: "db:migrate",
        signature: DatabaseMigrateCommand.signature,
        values: { "dry-run": false, ...values },
        application: applicationUsed,
        io: new ConsoleIo({ verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never }, captured.streams),
        handle: async (commandInput) => await command.handle(commandInput),
    });

    return { outcome: outcome, stdout: captured.stdout(), stderr: captured.stderr() };
}

/** The statements sent, other than the reads of the record table. */
function writesSent(): readonly string[]
{
    const texts: string[] = [];

    for (const statement of fakeDatabase.statements())
    {
        if (statement.text.includes("to_regclass") === false && statement.text.startsWith("select name from") === false)
        {
            texts.push(statement.text);
        }
    }

    return texts;
}

describe("db:migrate", () => {
    test("with no booted application it fails, naming what it needs", async () => {
        const run = await runCommand(null);

        expect(run.outcome.outcome).toBe("failed");
        if (run.outcome.outcome !== "failed") throw new Error("unreachable");
        expect(run.outcome.failure.message).toContain("needs a booted Voltis application");
    });

    test("an app with no database/migrations/ folder has nothing to run, and the database is not touched", async () => {
        const run = await runCommand(application());

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: ExitCode.Success });
        expect(run.stdout).toContain("There is no database/migrations/ folder");
        expect(fakeDatabase.statements()).toEqual([]);
    });

    test("a misnamed .sql file stops it with the invalid exit code, naming the file sanitised, before the database is touched", async () => {
        await writeMigration("0001_create_posts.sql", "create table posts (id int);");
        await writeMigration("0002_bad\x1B[2J.sql", "select 1;");

        const run = await runCommand(application());

        expect(run.outcome.outcome).toBe("failed");
        if (run.outcome.outcome !== "failed") throw new Error("unreachable");
        expect(run.outcome.failure.exitCode).toBe(ExitCode.Invalid);
        expect(run.outcome.failure.message).toContain("are not named as a migration is, so no migration was run");
        expect(run.outcome.failure.message).toContain("0002_bad");
        expect(run.outcome.failure.message).not.toContain("\x1B");
        expect(fakeDatabase.statements()).toEqual([]);
    });

    test("an empty pending migration stops it before any migration runs, even one listed before it", async () => {
        answerAsRun([]);
        await writeMigration("0001_create_posts.sql", "create table posts (id int);");
        await writeMigration("0002_add_title.sql", "  \n");

        const run = await runCommand(application());

        expect(run.outcome.outcome).toBe("failed");
        if (run.outcome.outcome !== "failed") throw new Error("unreachable");
        expect(run.outcome.failure.message).toContain("0002_add_title.sql is empty, so no migration was run");
        expect(writesSent()).toEqual([]);
    });

    test("a migration that has run is not read again, so an empty file already recorded does not stop the run", async () => {
        answerAsRun(["0001_create_posts.sql", "0002_add_title.sql"]);
        await writeMigration("0001_create_posts.sql", "");
        await writeMigration("0002_add_title.sql", "alter table posts add column title text;");

        const run = await runCommand(application());

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: ExitCode.Success });
        expect(run.stdout).toContain("Every migration in database/migrations/ has run on this database.");
        expect(writesSent()).toEqual([]);
    });

    test("--dry-run lists only the migrations that have not run, in run order, and writes nothing", async () => {
        answerAsRun(["0001_create_posts.sql"]);
        await writeMigration("0001_create_posts.sql", "create table posts (id int);");
        await writeMigration("10_add_index.sql", "create index posts_id on posts (id);");
        await writeMigration("2_add_title.sql", "alter table posts add column title text;");

        const run = await runCommand(application(), { "dry-run": true });

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: ExitCode.Success });
        expect(run.stdout).toContain("These migrations would run, in this order:\n  2_add_title.sql\n  10_add_index.sql\n");
        expect(run.stdout).not.toContain("0001_create_posts.sql");
        expect(writesSent()).toEqual([]);
    });
});
