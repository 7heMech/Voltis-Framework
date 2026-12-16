import { afterEach, describe, expect, test } from "bun:test";

import { Command } from "#voltis/modules/Console/Command";
import { MailInstallTableCommand } from "#voltis/modules/Console/Commands/MailInstallTableCommand";
import { MailPruneCommand } from "#voltis/modules/Console/Commands/MailPruneCommand";
import { AnsiMode } from "#voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "#voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "#voltis/modules/Console/Io/Verbosity";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import type { MailHistoryConfig } from "#voltis/modules/Mail/Config/MailConfig";
import { MailHistoryTableMismatchError } from "#voltis/modules/Mail/Errors/MailHistoryTableMismatchError";
import { MailHistoryTableMissingError } from "#voltis/modules/Mail/Errors/MailHistoryTableMissingError";
import { MailHistory } from "#voltis/modules/Mail/History/MailHistory";
import { MailHistorySchemaSql } from "#voltis/modules/Mail/History/MailHistorySchemaSql";
import { MailDispatcher } from "#voltis/modules/Mail/Internal/MailDispatcher";
import { MailOutcomeReporter } from "#voltis/modules/Mail/Internal/MailOutcomeReporter";
import { MailManager } from "#voltis/modules/Mail/MailManager";
import { MailSettings } from "#voltis/modules/Mail/MailSettings";
import { FrameworkEventDispatcher } from "#voltis/modules/Events/FrameworkEventDispatcher";
import type { Application } from "#voltis/modules/System/Application";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { CapturedConsoleStreams } from "#voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";
import { CommandTestRunner } from "#voltis/modules/Testing/Internal/Console/CommandTestRunner";
import type { CommandRunOutcome } from "#voltis/modules/Testing/Internal/Console/CommandTestRunner";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { FakeDatabase } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";
import { FakeSearchPathCatalogue } from "#voltis/modules/Testing/Internal/Database/FakeSearchPathCatalogue";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { MailTestWiring } from "#voltis/modules/Testing/Internal/Mail/MailTestWiring";

/**
 * The mail history's commands, run as the console runs them against a
 * booted app's `MailManager`: `mail:install-table` and `mail:prune`. Both
 * run whether or not the history is on, since an operator creates the
 * table before turning the history on and prunes it after turning it
 * off; and what a command echoes is sanitised before it reaches the
 * terminal.
 */

/** A command's run: how it ended, and what it wrote. */
type MailCommandRun = {
    readonly outcome: CommandRunOutcome;
    readonly stdout: string;
    readonly stderr: string;
};

/** A Mail module over a fake database, with the fake to script and read back. */
type MailOverFakeDatabase = {
    readonly manager: MailManager;
    readonly fakeDatabase: FakeDatabase;
};

/** How many rows one statement of a prune deletes, which a full chunk reports. */
const PRUNE_CHUNK_SIZE: number = 5_000;

const fakeDatabases: FakeDatabase[] = [];

/** A fake database the case's teardown releases. */
function newFakeDatabase(): FakeDatabase
{
    ensureTestLoggerBootstrapped();

    const fakeDatabase = FakeDatabase.create();

    fakeDatabases.push(fakeDatabase);

    return fakeDatabase;
}

/**
 * A Mail module over a fake database whose history table reads back
 * in the `public` schema with the columns `presentColumns` names, or as
 * absent when it names none, and whose deletes report `deletedCounts`, one for each chunk of
 * a prune, then none.
 */
async function mailOverFakeTable(
    presentColumns: readonly string[],
    history: MailHistoryConfig = {},
    deletedCounts: readonly number[] = []
): Promise<MailOverFakeDatabase>
{
    return await mailOverCatalogue(FakeSearchPathCatalogue.withTable(history.table ?? "mail_history", presentColumns), history, deletedCounts);
}

/** A Mail module over a fake database whose catalogue is `catalogue`, as `mailOverFakeTable()` builds one. */
async function mailOverCatalogue(
    catalogue: FakeSearchPathCatalogue,
    history: MailHistoryConfig = {},
    deletedCounts: readonly number[] = []
): Promise<MailOverFakeDatabase>
{
    const fakeDatabase = newFakeDatabase();
    const remainingDeletedCounts = [...deletedCounts];

    fakeDatabase.answerUnmatchedStatementsWith((statement) =>
    {
        const catalogueAnswer = catalogue.answer(statement);

        if (catalogueAnswer !== null)
        {
            return catalogueAnswer;
        }

        if (statement.text.startsWith("delete from"))
        {
            return { rows: [], affectedCount: remainingDeletedCounts.shift() ?? 0 };
        }

        return null;
    });

    const wiring = await MailTestWiring.create({ database: fakeDatabase, mail: { history: history } });

    return { manager: wiring.manager, fakeDatabase: fakeDatabase };
}

/** An application stand-in whose container holds `manager`, as a booted app's does. */
function applicationOver(manager: MailManager): Application
{
    const container = createTestServiceContainer();

    container.registerFrameworkSingleton(MailManager as unknown as ServiceConstructor<MailManager>, manager, "MailManager");

    return { container: container } as unknown as Application;
}

/** A console that cannot prompt, writing to `captured` with no colour. */
function plainConsoleOver(captured: CapturedConsoleStreams): ConsoleIo
{
    return new ConsoleIo({ verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never }, captured.streams);
}

/** Runs `mail:install-table`, with `--print` when asked, against `application`. */
async function runInstallTable(application: Application | null, print: boolean = false): Promise<MailCommandRun>
{
    const captured = CapturedConsoleStreams.create();
    const command = new MailInstallTableCommand();
    const outcome = await CommandTestRunner.run({
        command: command,
        commandName: "mail:install-table",
        signature: MailInstallTableCommand.signature,
        values: { print: print },
        application: application,
        io: plainConsoleOver(captured),
        handle: async (commandInput) => await command.handle(commandInput),
    });

    return { outcome: outcome, stdout: captured.stdout(), stderr: captured.stderr() };
}

/** Runs `mail:prune` against `application`. */
async function runPrune(application: Application | null): Promise<MailCommandRun>
{
    const captured = CapturedConsoleStreams.create();
    const command = new MailPruneCommand();
    const outcome = await CommandTestRunner.run({
        command: command,
        commandName: "mail:prune",
        signature: MailPruneCommand.signature,
        values: {},
        application: application,
        io: plainConsoleOver(captured),
        handle: async () => await command.handle(),
    });

    return { outcome: outcome, stdout: captured.stdout(), stderr: captured.stderr() };
}

/** The failure a run ended with, which it must have. */
function failureOf(run: MailCommandRun): { readonly exitCode: number; readonly message: string }
{
    if (run.outcome.outcome !== "failed")
    {
        throw new Error(`The command was expected to fail, but exited with ${run.outcome.exitCode}.`);
    }

    return { exitCode: run.outcome.failure.exitCode, message: run.outcome.failure.message };
}

/** The multi-statement SQL texts run on the fake's connections, as the install runs its DDL. */
function rawRunsOn(fakeDatabase: FakeDatabase): readonly string[]
{
    return fakeDatabase.connections.flatMap((connection) => connection.executedRawTexts);
}

/** The delete statements a prune sent, in order. */
function deletesSentOn(fakeDatabase: FakeDatabase): readonly string[]
{
    return fakeDatabase.statements().map((statement) => statement.text).filter((text) => text.startsWith("delete from"));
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

/**
 * A manager whose history table has a name the config validator would
 * refuse, built from settings read without it, as only a mistake in the
 * framework itself could produce. The commands sanitise the name where
 * they echo it whatever checked it earlier.
 */
function managerWithUncheckedTableName(tableName: string): MailOverFakeDatabase
{
    const fakeDatabase = newFakeDatabase();
    const catalogue = new FakeSearchPathCatalogue([]);

    fakeDatabase.answerUnmatchedStatementsWith((statement) => catalogue.answer(statement));

    const settings = MailSettings.fromConfig(
        { default: "log", mailers: { log: { driver: "log" } }, history: { enabled: true, table: tableName } },
        null
    );
    const history = new MailHistory(fakeDatabase.container, settings);
    const dispatcher = new MailDispatcher(
        fakeDatabase.container,
        settings,
        new MailOutcomeReporter(FrameworkEventDispatcher.withoutDispatcher(), history)
    );

    return { manager: new MailManager(settings, dispatcher, history), fakeDatabase: fakeDatabase };
}

afterEach(async () =>
{
    for (const fakeDatabase of fakeDatabases.splice(0))
    {
        await fakeDatabase.release();
    }
});

describe("mail:install-table", () =>
{
    test("--print shows the table's SQL, line by line, and runs nothing", async () =>
    {
        const { manager, fakeDatabase } = await mailOverFakeTable([]);
        const run = await runInstallTable(applicationOver(manager), true);

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(run.stdout.trimEnd()).toBe(MailHistorySchemaSql.render("mail_history").trimEnd());
        expect(fakeDatabase.statements()).toEqual([]);
        expect(rawRunsOn(fakeDatabase)).toEqual([]);
    });

    test("a table that is not there is created, by the SQL --print shows, and the command says so", async () =>
    {
        const { manager, fakeDatabase } = await mailOverFakeTable([]);
        const run = await runInstallTable(applicationOver(manager));

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(run.stdout).toContain("Created the mail history table 'public.mail_history'.");
        expect(rawRunsOn(fakeDatabase)).toEqual([MailHistorySchemaSql.render("mail_history")]);
    });

    test("a table already installed is reported as installed, and its statements are run again, since each can run twice safely", async () =>
    {
        const { manager, fakeDatabase } = await mailOverFakeTable(MailHistorySchemaSql.columnNames());
        const run = await runInstallTable(applicationOver(manager));

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(run.stdout).toContain("The mail history table 'public.mail_history' is already installed.");
        expect(run.stdout).not.toContain("Created");
        expect(rawRunsOn(fakeDatabase)).toEqual([MailHistorySchemaSql.render("mail_history")]);
    });

    test("an installed table an app added a column of its own to is still the mail history's", async () =>
    {
        const { manager } = await mailOverFakeTable([...MailHistorySchemaSql.columnNames(), "tenant_id"]);
        const run = await runInstallTable(applicationOver(manager));

        expect(run.stdout).toContain("The mail history table 'public.mail_history' is already installed.");
    });

    test("a table of the same name that lacks columns the history writes is refused with MailHistoryTableMismatchError, naming them, and nothing is run on it", async () =>
    {
        const { manager, fakeDatabase } = await mailOverFakeTable(["id", "message_id", "subject"]);
        const refusal = await FailureCapture.rejection(
            async () => await runInstallTable(applicationOver(manager)),
            MailHistoryTableMismatchError
        );

        expect([refusal.schemaName, refusal.tableName, refusal.relationKind]).toEqual(["public", "mail_history", "table"]);
        expect(refusal.missingColumns).toEqual(["mailer", "status", "mail_class", "sender", "recipients", "attempts", "error", "recorded_at"]);
        expect(refusal.message).toContain("Nothing was changed.");
        expect(rawRunsOn(fakeDatabase)).toEqual([]);
    });

    test("a table installed in a schema the search path reaches after the one an install creates in is kept: reported in its own schema, with nothing run", async () =>
    {
        const catalogue = new FakeSearchPathCatalogue([{
            schemaName: "public",
            tableName: "mail_history",
            columns: MailHistorySchemaSql.columnNames().map((columnName) => ({ name: columnName, type: "text" })),
        }], ["app", "public"]);
        const { manager, fakeDatabase } = await mailOverCatalogue(catalogue);
        const run = await runInstallTable(applicationOver(manager));

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(run.stdout).toContain("The mail history table 'public.mail_history' is already installed.");
        expect(rawRunsOn(fakeDatabase)).toEqual([]);
    });

    test("a table of another shape in a schema the search path reaches later is refused, naming that schema and why nothing is created ahead of it", async () =>
    {
        const catalogue = new FakeSearchPathCatalogue([
            { schemaName: "public", tableName: "mail_history", columns: [{ name: "id", type: "bigint" }] },
        ], ["app", "public"]);
        const { manager, fakeDatabase } = await mailOverCatalogue(catalogue);
        const refusal = await FailureCapture.rejection(async () => await runInstallTable(applicationOver(manager)), MailHistoryTableMismatchError);

        expect(refusal.schemaName).toBe("public");
        expect(refusal.message).toContain("It is in schema 'public', which the search path reaches after 'app'");
        expect(refusal.message).toContain("or drop 'public.mail_history' and run");
        expect(rawRunsOn(fakeDatabase)).toEqual([]);
    });

    test("it runs with the history off, on the table the settings name", async () =>
    {
        const { manager, fakeDatabase } = await mailOverFakeTable([], { enabled: false, table: "sent_mail" });
        const run = await runInstallTable(applicationOver(manager));

        expect(run.stdout).toContain("Created the mail history table 'public.sent_mail'.");
        expect(rawRunsOn(fakeDatabase)).toEqual([MailHistorySchemaSql.render("sent_mail")]);
    });

    test("with no booted application it fails, naming what it needs", async () =>
    {
        const failure = failureOf(await runInstallTable(null));

        expect(failure.exitCode).toBe(Command.FAILURE);
        expect(failure.message).toBe(
            "mail:install-table needs a booted Voltis application — run it from inside a Voltis project directory."
        );
    });

    test("a table name holding control bytes, which only settings read without the config validator could carry, is echoed sanitised in the report and in the printed SQL", async () =>
    {
        const hostileTableName = "mail\x1b]0;retitled\x07_history\x7f";
        const { manager } = managerWithUncheckedTableName(hostileTableName);
        const created = await runInstallTable(applicationOver(manager));
        const printed = await runInstallTable(applicationOver(manager), true);

        expect(created.stdout).toContain("Created the mail history table '");
        expect(created.stdout).toContain("_history");
        expect(holdsRawControl(created.stdout)).toBe(false);
        expect(printed.stdout).toContain("create table if not exists");
        expect(holdsRawControl(printed.stdout)).toBe(false);
    });
});

describe("mail:prune", () =>
{
    test("deletes the rows past the retention and reports how many", async () =>
    {
        const { manager, fakeDatabase } = await mailOverFakeTable([], { enabled: true }, [3]);
        const run = await runPrune(applicationOver(manager));

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(run.stdout).toContain("Deleted 3 old row(s) of the mail history.");
        expect(deletesSentOn(fakeDatabase)).toHaveLength(1);
        expect(deletesSentOn(fakeDatabase)[0]).toStartWith("delete from \"mail_history\"");
    });

    test("a prune of more rows than one statement deletes reports their total across its statements", async () =>
    {
        const { manager, fakeDatabase } = await mailOverFakeTable([], { enabled: true }, [PRUNE_CHUNK_SIZE, 12]);
        const run = await runPrune(applicationOver(manager));

        expect(run.stdout).toContain(`Deleted ${PRUNE_CHUNK_SIZE + 12} old row(s) of the mail history.`);
        expect(deletesSentOn(fakeDatabase)).toHaveLength(2);
    });

    test("with nothing old enough it says so, and still succeeds", async () =>
    {
        const { manager } = await mailOverFakeTable([], { enabled: true });
        const run = await runPrune(applicationOver(manager));

        expect(run.outcome).toEqual({ outcome: "exited", exitCode: 0 });
        expect(run.stdout).toContain("There were no old rows of the mail history to delete.");
        expect(run.stdout).not.toContain("Deleted");
    });

    test("it prunes with the history off, on the table the settings name, since rows written before it was turned off still age", async () =>
    {
        const { manager, fakeDatabase } = await mailOverFakeTable([], { enabled: false, table: "sent_mail" }, [2]);
        const run = await runPrune(applicationOver(manager));

        expect(run.stdout).toContain("Deleted 2 old row(s) of the mail history.");
        expect(deletesSentOn(fakeDatabase)[0]).toStartWith("delete from \"sent_mail\"");
    });

    test("a history table that does not exist is thrown as MailHistoryTableMissingError, naming the table and the command that creates it", async () =>
    {
        const { manager, fakeDatabase } = await mailOverFakeTable([], { enabled: true });

        fakeDatabase.prepareEachConnection((connection) =>
        {
            connection.scriptFailureFor("delete from", new QueryExecutionError(
                "relation \"mail_history\" does not exist",
                { sqlState: "42P01", sql: "delete from \"mail_history\"", parameterCount: 2 }
            ));
        });

        const refusal = await FailureCapture.rejection(async () => await runPrune(applicationOver(manager)), MailHistoryTableMissingError);

        expect(refusal.tableName).toBe("mail_history");
        expect(refusal.message).toContain("Create it with 'bun voltis mail:install-table'");
        expect(refusal.cause).toBeInstanceOf(QueryExecutionError);
    });

    test("a prune that fails for another reason than a missing table is thrown as the database's own error", async () =>
    {
        const { manager, fakeDatabase } = await mailOverFakeTable([], { enabled: true });
        const permissionDenied = new QueryExecutionError(
            "permission denied for table mail_history",
            { sqlState: "42501", sql: "delete from \"mail_history\"", parameterCount: 2 }
        );

        fakeDatabase.prepareEachConnection((connection) =>
        {
            connection.scriptFailureFor("delete from", permissionDenied);
        });

        const refusal = await FailureCapture.rejection(async () => await runPrune(applicationOver(manager)), QueryExecutionError);

        expect(refusal).toBe(permissionDenied);
    });

    test("with no booted application it fails, naming what it needs", async () =>
    {
        const failure = failureOf(await runPrune(null));

        expect(failure.exitCode).toBe(Command.FAILURE);
        expect(failure.message).toBe("mail:prune needs a booted Voltis application — run it from inside a Voltis project directory.");
    });
});
