import { afterEach, describe, expect, test } from "bun:test";

import type { AuthFrameworkModule } from "@voltis/modules/Auth/AuthFrameworkModule";
import { AuthSettings } from "@voltis/modules/Auth/AuthSettings";
import { AuthNotConfiguredError } from "@voltis/modules/Auth/Errors/AuthNotConfiguredError";
import { AuthTableMismatchError } from "@voltis/modules/Auth/Errors/AuthTableMismatchError";
import { AuthSchemaSql } from "@voltis/modules/Auth/Install/AuthSchemaSql";
import type { AuthTableKey } from "@voltis/modules/Auth/Types/AuthTableKey";
import { AuthInstallTablesCommand } from "@voltis/modules/Console/Commands/AuthInstallTablesCommand";
import { AuthPruneCommand } from "@voltis/modules/Console/Commands/AuthPruneCommand";
import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import type { Application } from "@voltis/modules/System/Application";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { authConfig } from "@voltis/modules/Testing/Internal/Auth/AuthFixtureDefaults";
import { AuthModuleBoot } from "@voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { AuthTableCatalogue } from "@voltis/modules/Testing/Internal/Auth/AuthTableCatalogue";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { installTestConfigRepository } from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { CapturedConsoleStreams } from "@voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";
import { CommandTestRunner } from "@voltis/modules/Testing/Internal/Console/CommandTestRunner";
import type { CommandRunOutcome } from "@voltis/modules/Testing/Internal/Console/CommandTestRunner";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { FakeSearchPathCatalogue } from "@voltis/modules/Testing/Internal/Database/FakeSearchPathCatalogue";
import type { FakeCatalogueRelation } from "@voltis/modules/Testing/Internal/Database/FakeSearchPathCatalogue";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * Auth's two commands, run as the console runs them against a booted
 * app's container: `auth:install-tables`, which creates the users table
 * and the tables of links and codes or prints their SQL, and
 * `auth:prune`, which deletes expired links and codes. The install runs
 * DDL against an app's database, so this file pins that `--print` runs
 * nothing, that a table of another shape is refused with nothing
 * created, and that what the database names is sanitised before it
 * reaches the terminal. Creating the tables against Postgres, and
 * running the other modules' installs beside them, is the live tier's.
 */

/** The names of the three tables of links and codes, as the defaults give them. */
const TABLE_NAMES = AuthSettings.fromConfig(authConfig).tableNames;

/** Auth's tables of links and codes, left out of a catalogue that holds only the users table. */
const LINK_AND_CODE_TABLES: readonly AuthTableKey[] = ["resetTokens", "magicLinks", "verificationCodes"];

/** A schema name a hostile database could answer with: an escape that would retitle the terminal. */
const HOSTILE_SCHEMA_NAME = "app\x1b]0;owned\x07";

/** A command's run: how it ended, and what it wrote. */
type AuthCommandRun = {
    readonly outcome: CommandRunOutcome;
    readonly stdout: string;
    readonly stderr: string;
};

const bootedOverCatalogue: { readonly authModule: AuthFrameworkModule; readonly container: ServiceContainer; readonly database: FakeDatabase }[] = [];

// Registered before the wiring's isolation, so each fake is released
// while the logger its shutdown writes to is still bound.
afterEach(async () =>
{
    for (const booted of bootedOverCatalogue.splice(0))
    {
        await booted.authModule.shutdown(booted.container);
        await booted.database.release();
    }
});

AuthTestWiring.installIsolation();

/** An application stand-in over `container`, as a booted app's console hands a command its own. */
function applicationOver(container: ServiceContainer): Application
{
    return { container: container } as unknown as Application;
}

/** A console that cannot prompt and writes no colour, over `captured`. */
function consoleOver(captured: CapturedConsoleStreams): ConsoleIo
{
    return new ConsoleIo({ verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never }, captured.streams);
}

/** Runs `auth:install-tables`, with `--print` when asked, against `application`. */
async function runInstallTables(application: Application | null, print: boolean = false): Promise<AuthCommandRun>
{
    const captured = CapturedConsoleStreams.create();
    const command = new AuthInstallTablesCommand();
    const outcome = await CommandTestRunner.run({
        command: command,
        commandName: "auth:install-tables",
        signature: AuthInstallTablesCommand.signature,
        values: { print: print },
        application: application,
        io: consoleOver(captured),
        handle: async (commandInput) => await command.handle(commandInput),
    });

    return { outcome: outcome, stdout: captured.stdout(), stderr: captured.stderr() };
}

/** Runs `auth:prune` against `application`. */
async function runPrune(application: Application | null): Promise<AuthCommandRun>
{
    const captured = CapturedConsoleStreams.create();
    const command = new AuthPruneCommand();
    const outcome = await CommandTestRunner.run({
        command: command,
        commandName: "auth:prune",
        signature: AuthPruneCommand.signature,
        values: {},
        application: application,
        io: consoleOver(captured),
        handle: async () => await command.handle(),
    });

    return { outcome: outcome, stdout: captured.stdout(), stderr: captured.stderr() };
}

/** The failure a run ended with, which it must have. */
function failureOf(run: AuthCommandRun): { readonly exitCode: number; readonly message: string }
{
    if (run.outcome.outcome !== "failed")
    {
        throw new Error(`The command was expected to fail, but exited with ${run.outcome.exitCode}.`);
    }

    return { exitCode: run.outcome.failure.exitCode, message: run.outcome.failure.message };
}

/**
 * The Auth module booted over a fake database whose search path is
 * `searchPath` and which holds `relations`, with the test users table
 * configured: the container a booted app hands the install command.
 */
async function containerOverCatalogue(relations: readonly FakeCatalogueRelation[], searchPath: readonly string[] = ["public"]): Promise<{
    readonly container: ServiceContainer;
    readonly database: FakeDatabase;
}>
{
    installCapturingLogger();

    const catalogue = new FakeSearchPathCatalogue(relations, searchPath);
    const database = FakeDatabase.bind();

    database.answerUnmatchedStatementsWith((statement) => catalogue.answer(statement));

    const booted = await AuthModuleBoot.boot(installTestConfigRepository(), { container: database.container, databaseManager: database.manager });

    bootedOverCatalogue.push({ authModule: booted.authModule, container: booted.container, database: database });
    booted.auth.configure({ users: TestUsersTable.forAuthConfigure(TestUsersTable.bigint), mail: AuthTestWiring.FIXTURE_MAIL_CLASSES });

    return { container: booted.container, database: database };
}

/** The multi-statement SQL the install ran on the fake's connections, as it runs its DDL. */
function rawRunsOn(database: FakeDatabase): readonly string[]
{
    return database.connections.flatMap((connection) => connection.executedRawTexts);
}

/** Whether `text` holds a raw C0 control or DEL beyond the newlines the console writes. */
function holdsRawControl(text: string): boolean
{
    return [...text].some((character) =>
    {
        const codePoint = character.codePointAt(0) as number;

        return (codePoint < 0x20 && codePoint !== 0x0a) || codePoint === 0x7f;
    });
}

describe("auth:install-tables", () =>
{
    test("--print shows the SQL the install runs, line by line, and runs nothing", async () =>
    {
        const { container, database } = await containerOverCatalogue([]);

        const run = await runInstallTables(applicationOver(container), true);

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(run.stdout.trimEnd()).toBe(AuthSchemaSql.render(TestUsersTable.bigint.$definition, TABLE_NAMES).trimEnd());
        expect(database.statements()).toEqual([]);
        expect(rawRunsOn(database)).toEqual([]);
    });

    test("with no booted application it fails, naming what it needs, and touches no database", async () =>
    {
        const run = await runInstallTables(null);

        expect(failureOf(run).message).toBe(
            "auth:install-tables needs a booted Voltis application — run it from inside a Voltis project directory."
        );
    });

    test("in an app that never called Auth.configure() it is refused with AuthNotConfiguredError, naming the command", async () =>
    {
        const wiring = await AuthTestWiring.create({ configuresAuth: false });

        const refusal = await FailureCapture.rejection(async () => await runInstallTables(applicationOver(wiring.container)), AuthNotConfiguredError);

        expect(refusal.message).toContain("auth:install-tables");
        expect(wiring.database.statements()).toEqual([]);
    });

    test("in a database with none of auth's tables it creates all four in one run, and names each with its schema", async () =>
    {
        const { container, database } = await containerOverCatalogue([]);

        const run = await runInstallTables(applicationOver(container));

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(run.stdout).toContain(
            `Created: public.users, public.${TABLE_NAMES.resetTokens}, public.${TABLE_NAMES.magicLinks}, public.${TABLE_NAMES.verificationCodes}.`
        );
        expect(rawRunsOn(database)).toEqual([AuthSchemaSql.render(TestUsersTable.bigint.$definition, TABLE_NAMES)]);
    });

    test("over a users table already installed, it reports it as installed, creates the other three, and names the app's own columns the table lacks with how to add each", async () =>
    {
        const { container, database } = await containerOverCatalogue(AuthTableCatalogue.authTables(TestUsersTable.bigint, { leftOut: LINK_AND_CODE_TABLES }));

        const run = await runInstallTables(applicationOver(container));

        expect(run.stdout).toContain(`Created: public.${TABLE_NAMES.resetTokens}, public.${TABLE_NAMES.magicLinks}, public.${TABLE_NAMES.verificationCodes}.`);
        expect(run.stdout).toContain("Already installed: public.users.");
        expect(run.stdout).toContain("which 'public.users' does not have yet: first_name, last_name.");
        expect(run.stdout).toContain("ALTER TABLE public.users ADD COLUMN first_name <its type>;");
        // The installed table is in the schema a new one would be made in,
        // so its `create table if not exists` runs too, and leaves it as it is.
        expect(rawRunsOn(database)).toEqual([AuthSchemaSql.render(TestUsersTable.bigint.$definition, TABLE_NAMES)]);
    });

    test("a users table of another shape is refused with AuthTableMismatchError, naming the columns it lacks, and nothing is created", async () =>
    {
        const { container, database } = await containerOverCatalogue([
            { schemaName: "public", tableName: "users", columns: [{ name: "id", type: "bigint" }, { name: "email", type: "text" }] },
        ]);

        const refusal = await FailureCapture.rejection(async () => await runInstallTables(applicationOver(container)), AuthTableMismatchError);

        expect(refusal.message).toContain("password_hash");
        expect(rawRunsOn(database)).toEqual([]);
    });

    test("a name that reaches a view, not a table, is refused, and nothing is created", async () =>
    {
        const { container, database } = await containerOverCatalogue(
            AuthTableCatalogue.authTables(TestUsersTable.bigint, { leftOut: LINK_AND_CODE_TABLES }).map((relation) => ({ ...relation, relationKind: "v" }))
        );

        const refusal = await FailureCapture.rejection(async () => await runInstallTables(applicationOver(container)), AuthTableMismatchError);

        expect(refusal.message).toContain("view");
        expect(rawRunsOn(database)).toEqual([]);
    });

    test("a schema name the database answers with is sanitised where the command echoes it", async () =>
    {
        const { container } = await containerOverCatalogue([], [HOSTILE_SCHEMA_NAME]);

        const run = await runInstallTables(applicationOver(container));

        expect(run.stdout).toContain("Created: ");
        expect(run.stdout).toContain("users");
        expect(holdsRawControl(run.stdout)).toBe(false);
    });
});

describe("auth:prune", () =>
{
    test("deletes the expired links and codes, and reports how many of each kind", async () =>
    {
        const wiring = await AuthTestWiring.create();

        // The fake deletes nothing, so each DELETE's count is the database's answer, scripted.
        wiring.database.reshapeAnswerToNextStatementContaining(`delete from "${TABLE_NAMES.resetTokens}"`, () => ({ rows: [], affectedCount: 2, columnNames: [] }));
        wiring.database.reshapeAnswerToNextStatementContaining(`delete from "${TABLE_NAMES.magicLinks}"`, () => ({ rows: [], affectedCount: 3, columnNames: [] }));
        wiring.database.reshapeAnswerToNextStatementContaining(`delete from "${TABLE_NAMES.verificationCodes}"`, () => ({ rows: [], affectedCount: 1, columnNames: [] }));

        const run = await runPrune(applicationOver(wiring.container));

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(run.stdout).toContain("Deleted 5 expired link(s), and 1 expired code(s) and unconfirmed change(s) of address.");
    });

    test("with nothing expired it says so, and succeeds", async () =>
    {
        const wiring = await AuthTestWiring.create();

        const run = await runPrune(applicationOver(wiring.container));

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(run.stdout).toContain("There were no expired auth links, codes or unconfirmed changes of address to delete.");
    });

    test("in an app that never called Auth.configure() it reads nothing, says why, and succeeds", async () =>
    {
        const wiring = await AuthTestWiring.create({ configuresAuth: false });

        const run = await runPrune(applicationOver(wiring.container));

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(run.stdout).toContain("This app has not called Auth.configure(), so it keeps no auth links or codes to delete.");
        expect(wiring.database.statements()).toEqual([]);
    });

    test("a table of links the database does not have fails the command, naming the table and the command that creates it", async () =>
    {
        const wiring = await AuthTestWiring.create();

        wiring.database.failNextStatementContaining(`delete from "${TABLE_NAMES.resetTokens}"`, new QueryExecutionError(
            `relation "${TABLE_NAMES.resetTokens}" does not exist`,
            { sqlState: "42P01", sql: "delete", parameterCount: 0 }
        ));

        const failure = failureOf(await runPrune(applicationOver(wiring.container)));

        expect(failure.message).toBe(
            `The table '${TABLE_NAMES.resetTokens}' does not exist. Create auth's tables with 'bun voltis auth:install-tables'.`
        );
    });

    test("with no booted application it fails, naming what it needs", async () =>
    {
        expect(failureOf(await runPrune(null)).message).toBe(
            "auth:prune needs a booted Voltis application — run it from inside a Voltis project directory."
        );
    });
});
