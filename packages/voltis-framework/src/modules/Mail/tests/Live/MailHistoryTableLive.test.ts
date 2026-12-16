import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";

import type { MailHistoryConfig } from "#voltis/modules/Mail/Config/MailConfig";
import { MailConfigInvalidError } from "#voltis/modules/Mail/Errors/MailConfigInvalidError";
import { MailHistoryTableMismatchError } from "#voltis/modules/Mail/Errors/MailHistoryTableMismatchError";
import { MailHistoryTableMissingError } from "#voltis/modules/Mail/Errors/MailHistoryTableMissingError";
import { MailHistorySchemaSql } from "#voltis/modules/Mail/History/MailHistorySchemaSql";
import { MailManager } from "#voltis/modules/Mail/MailManager";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveApp } from "#voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { recordsCapturedOnChannel } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { LocalSmtpServer } from "#voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { MailLiveApp } from "#voltis/modules/Testing/Internal/Mail/MailLiveApp";
import type { ComposedMailLiveApp } from "#voltis/modules/Testing/Internal/Mail/MailLiveApp";
import { SubprocessApp } from "#voltis/modules/Testing/Internal/Process/SubprocessApp";

/**
 * The mail history's table on real Postgres: what `mail:install-table`
 * creates, run as a real command, a second run, `--print`, a table of that
 * name with another shape, the longest name `mail.history.table` may hold
 * and one byte more, and an app that turns the history on before its table
 * exists.
 *
 * Runs only under the open gate (`bun run test:mail:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "mail_history_table" });

/** How many bytes of a name Postgres keeps. */
const POSTGRES_NAME_BYTES: number = 63;

/** The suffix of the table's longer index name: the one the table's own name has to leave room for. */
const LONGER_INDEX_SUFFIX: string = "_recorded_at_idx";

/**
 * A table name of 47 bytes: with {@link LONGER_INDEX_SUFFIX} after it, the
 * index name is exactly the 63 bytes Postgres keeps.
 */
const LONGEST_TABLE_NAME: string = `mail_history_${"k".repeat(34)}`;

/** One byte longer than {@link LONGEST_TABLE_NAME}. */
const ONE_BYTE_TOO_LONG_TABLE_NAME: string = `${LONGEST_TABLE_NAME}x`;

/** Every column the history writes, as Postgres reports each once the table is installed. */
const INSTALLED_COLUMNS: readonly ColumnDescription[] = [
    { name: "id", type: "uuid", notNull: true },
    { name: "message_id", type: "text", notNull: true },
    { name: "mailer", type: "text", notNull: true },
    { name: "status", type: "text", notNull: true },
    { name: "mail_class", type: "text", notNull: false },
    { name: "subject", type: "text", notNull: false },
    { name: "sender", type: "text", notNull: false },
    { name: "recipients", type: "jsonb", notNull: true },
    { name: "attempts", type: "integer", notNull: true },
    { name: "error", type: "text", notNull: false },
    { name: "recorded_at", type: "timestamp(3) with time zone", notNull: true },
];

/** How long one command of the composed app may take to exit: a boot and one statement or two. */
const COMMAND_EXIT_TIMEOUT_MS: number = 15_000;

/**
 * The time a case may take: room for two commands at their bound, the
 * most any case runs, beside an in-process boot and the case's own reads.
 */
const CASE_TIMEOUT_MS: number = 2 * COMMAND_EXIT_TIMEOUT_MS + 15_000;

/** The phrase the history's log line about a row it could not write ends with, naming the command that creates the table. */
const UNWRITTEN_ROW_LOG_PHRASE: string = "If the table does not exist, create it with `bun voltis mail:install-table`.";

type ColumnDescription = {
    readonly name: string;
    readonly type: string;
    readonly notNull: boolean;
};

type IndexDescription = {
    readonly name: string;
    readonly definition: string;
};

/** A mail live app over a local mail server, with the mail history set as `history` says. */
async function composeApp(applicationName: string, history: MailHistoryConfig): Promise<{ readonly app: ComposedMailLiveApp; readonly server: LocalSmtpServer }>
{
    const server = await LocalSmtpServer.start();
    const app = await MailLiveApp.compose(harness, {
        applicationName: applicationName,
        mailers: { local: server.mailerConfig() },
        history: history,
    });

    return { app: app, server: server };
}

async function tableExists(tableName: string): Promise<boolean>
{
    const result = await harness.adminExecute("select to_regclass($1) is not null as present", [harness.qualifiedName(tableName)]);

    return result.rows[0]?.["present"] === true;
}

/** The columns of `tableName` in the test file's schema, in their order, as the server reports them. */
async function columnsOf(tableName: string): Promise<readonly ColumnDescription[]>
{
    const result = await harness.adminExecute(
        "select attname::text as name, format_type(atttypid, atttypmod) as type, attnotnull as not_null from pg_attribute "
        + "where attrelid = to_regclass($1) and attnum > 0 and not attisdropped order by attnum",
        [harness.qualifiedName(tableName)]
    );

    return result.rows.map((row) => ({ name: String(row["name"]), type: String(row["type"]), notNull: row["not_null"] === true }));
}

/** The columns of `tableName`'s primary key. */
async function primaryKeyOf(tableName: string): Promise<readonly string[]>
{
    const result = await harness.adminExecute(
        "select attribute.attname::text as name from pg_index key "
        + "join pg_attribute attribute on attribute.attrelid = key.indrelid and attribute.attnum = any(key.indkey) "
        + "where key.indrelid = to_regclass($1) and key.indisprimary",
        [harness.qualifiedName(tableName)]
    );

    return result.rows.map((row) => String(row["name"]));
}

/** Every index on `tableName` in the test file's schema, its primary key's included, by name. */
async function indexesOf(tableName: string): Promise<readonly IndexDescription[]>
{
    const result = await harness.adminExecute(
        "select indexname::text as name, indexdef as definition from pg_indexes where schemaname = $1 and tablename = $2 order by indexname",
        [harness.schemaName, tableName]
    );

    return result.rows.map((row) => ({ name: String(row["name"]), definition: String(row["definition"]) }));
}

/** The index names and the column each covers, as an install of `tableName` makes them. */
function installedIndexesOf(tableName: string): readonly { readonly name: string; readonly definitionEnding: string }[]
{
    return [
        { name: `${tableName}_message_id_idx`, definitionEnding: "USING btree (message_id)" },
        { name: `${tableName}_pkey`, definitionEnding: "USING btree (id)" },
        { name: `${tableName}_recorded_at_idx`, definitionEnding: "USING btree (recorded_at)" },
    ];
}

async function expectInstalledShape(tableName: string): Promise<void>
{
    expect(await columnsOf(tableName)).toEqual(INSTALLED_COLUMNS);
    expect(await primaryKeyOf(tableName)).toEqual(["id"]);

    const indexes = await indexesOf(tableName);

    expect(indexes.map((index) => index.name)).toEqual(installedIndexesOf(tableName).map((index) => index.name));

    for (const [position, expectedIndex] of installedIndexesOf(tableName).entries())
    {
        expect(indexes[position]?.definition.endsWith(expectedIndex.definitionEnding)).toBe(true);
    }
}

/** Adds one row to an installed table by hand, so a case can see whether a later step kept it. */
async function insertHandWrittenRow(tableName: string, messageId: string): Promise<void>
{
    await harness.adminExecute(
        `insert into ${harness.qualifiedName(tableName)} (id, message_id, mailer, status, recipients, attempts, recorded_at) `
        + "values (gen_random_uuid(), $1, 'local', 'sent', '{\"to\":[],\"cc\":[],\"bcc\":[]}'::jsonb, 1, now())",
        [messageId]
    );
}

/** The message id of every row of the history's table `tableName`, oldest first. */
async function messageIdsIn(tableName: string): Promise<readonly string[]>
{
    return (await MailLiveApp.historyRowsOf(harness, tableName)).map((row) => String(row["message_id"]));
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.resetOwnSchemas();
});

afterAll(async () =>
{
    await harness.stop();
});

describe("mail:install-table on real Postgres", () =>
{
    // Registered first, so a command still running from a composed root is
    // killed before LiveApp's teardown removes the root.
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    liveTest("it creates the table with every column the history writes, its primary key and both indexes named after the table, and says it created it", async () =>
    {
        const { app } = await composeApp("voltis-live-mail-table-create", { enabled: true });

        const run = await SubprocessApp.runToExit(app.composedRoot, { arguments: ["mail:install-table"], exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS });

        run.expectExitCode(0);
        expect(run.standardOutput).toContain(`Created the mail history table '${harness.schemaName}.${MailLiveApp.HISTORY_TABLE}'.`);
        await expectInstalledShape(MailLiveApp.HISTORY_TABLE);
    }, CASE_TIMEOUT_MS);

    liveTest("run a second time, it reports the table already installed and leaves its columns, its indexes and its rows as they were", async () =>
    {
        const { app } = await composeApp("voltis-live-mail-table-again", { enabled: true });

        (await SubprocessApp.runToExit(app.composedRoot, { arguments: ["mail:install-table"], exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS })).expectExitCode(0);
        await insertHandWrittenRow(MailLiveApp.HISTORY_TABLE, "<kept@example.test>");

        const secondRun = await SubprocessApp.runToExit(app.composedRoot, { arguments: ["mail:install-table"], exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS });

        secondRun.expectExitCode(0);
        expect(secondRun.standardOutput).toContain(`The mail history table '${harness.schemaName}.${MailLiveApp.HISTORY_TABLE}' is already installed.`);
        expect(secondRun.standardOutput).not.toContain("Created the mail history table");
        await expectInstalledShape(MailLiveApp.HISTORY_TABLE);
        expect(await messageIdsIn(MailLiveApp.HISTORY_TABLE)).toEqual(["<kept@example.test>"]);
    }, CASE_TIMEOUT_MS);

    liveTest("with --print it shows the SQL and creates nothing, and that SQL, run as it is, makes the table an install then reports as installed", async () =>
    {
        const { app } = await composeApp("voltis-live-mail-table-print", { enabled: true });

        const printRun = await SubprocessApp.runToExit(app.composedRoot, { arguments: ["mail:install-table", "--print"], exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS });

        printRun.expectExitCode(0);
        expect(printRun.standardOutput).toContain(`create table if not exists "${MailLiveApp.HISTORY_TABLE}" (`);
        expect(printRun.standardOutput).toContain(`create index if not exists "${MailLiveApp.HISTORY_TABLE}_message_id_idx" on "${MailLiveApp.HISTORY_TABLE}" ("message_id");`);
        expect(printRun.standardOutput).toContain(`create index if not exists "${MailLiveApp.HISTORY_TABLE}_recorded_at_idx" on "${MailLiveApp.HISTORY_TABLE}" ("recorded_at");`);
        expect(await tableExists(MailLiveApp.HISTORY_TABLE)).toBe(false);

        // What an operator would do with the printed SQL: run it by hand.
        await harness.adminExecuteRaw(printRun.standardOutput);
        await expectInstalledShape(MailLiveApp.HISTORY_TABLE);

        const installRun = await SubprocessApp.runToExit(app.composedRoot, { arguments: ["mail:install-table"], exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS });

        installRun.expectExitCode(0);
        expect(installRun.standardOutput).toContain(`The mail history table '${harness.schemaName}.${MailLiveApp.HISTORY_TABLE}' is already installed.`);
    }, CASE_TIMEOUT_MS);
});

describe("mail:install-table and a table of that name with another shape", () =>
{
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    liveTest("a table that lacks columns the history writes is refused with MailHistoryTableMismatchError naming them, the command exits 1, and the table is left as it was, rows and all", async () =>
    {
        const { app } = await composeApp("voltis-live-mail-table-mismatch", { enabled: true });

        await harness.adminExecuteRaw(
            `create table ${harness.qualifiedName(MailLiveApp.HISTORY_TABLE)} (id uuid primary key, recipients jsonb not null, note text); `
            + `insert into ${harness.qualifiedName(MailLiveApp.HISTORY_TABLE)} (id, recipients, note) values (gen_random_uuid(), '{}'::jsonb, 'an app''s own row')`
        );

        const application = await LiveApp.boot(app.composedRoot);
        const mail = await application.container.resolve(MailManager);
        const refusal = await FailureCapture.rejection(
            async () => await (await mail.historyTableInstaller()).install(),
            MailHistoryTableMismatchError
        );

        expect([refusal.schemaName, refusal.tableName]).toEqual([harness.schemaName, MailLiveApp.HISTORY_TABLE]);
        expect(refusal.missingColumns).toEqual(["message_id", "mailer", "status", "mail_class", "subject", "sender", "attempts", "error", "recorded_at"]);

        const run = await SubprocessApp.runToExit(app.composedRoot, { arguments: ["mail:install-table"], exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS });

        run.expectExitCode(1);
        expect(run.terminalText).toContain("MailHistoryTableMismatchError");
        expect(run.terminalText).toContain(
            `The mail history cannot use '${harness.schemaName}.${MailLiveApp.HISTORY_TABLE}', which its table name ` +
            `'${MailLiveApp.HISTORY_TABLE}' reaches on the search path: it is not in the shape the mail history needs, since ` +
            "it lacks the columns message_id, mailer, status, mail_class, subject, sender, attempts, error, recorded_at."
        );
        expect((await columnsOf(MailLiveApp.HISTORY_TABLE)).map((column) => column.name)).toEqual(["id", "recipients", "note"]);

        const keptRows = await harness.adminExecute(`select note from ${harness.qualifiedName(MailLiveApp.HISTORY_TABLE)}`);

        expect(keptRows.rows).toEqual([{ note: "an app's own row" }]);
    }, CASE_TIMEOUT_MS);

    liveTest("a column dropped from an installed table counts as missing, though Postgres keeps a dropped column's slot in the table", async () =>
    {
        const { app } = await composeApp("voltis-live-mail-table-dropped", { enabled: true });

        (await SubprocessApp.runToExit(app.composedRoot, { arguments: ["mail:install-table"], exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS })).expectExitCode(0);
        await harness.adminExecuteRaw(`alter table ${harness.qualifiedName(MailLiveApp.HISTORY_TABLE)} drop column error`);

        // The dropped column is still listed by the server, marked as dropped.
        const droppedSlots = await harness.adminExecute(
            "select count(*)::int as dropped from pg_attribute where attrelid = to_regclass($1) and attisdropped",
            [harness.qualifiedName(MailLiveApp.HISTORY_TABLE)]
        );

        expect(droppedSlots.rows[0]?.["dropped"]).toBe(1);

        const application = await LiveApp.boot(app.composedRoot);
        const mail = await application.container.resolve(MailManager);
        const refusal = await FailureCapture.rejection(
            async () => await (await mail.historyTableInstaller()).install(),
            MailHistoryTableMismatchError
        );

        expect(refusal.missingColumns).toEqual(["error"]);
    }, CASE_TIMEOUT_MS);
});

describe("mail.history.table at the longest name Postgres keeps whole in the index names", () =>
{
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    liveTest("a table name of 47 bytes installs with both indexes named in full, and a sent mail's row is written to it", async () =>
    {
        expect(Buffer.byteLength(LONGEST_TABLE_NAME, "utf8") + LONGER_INDEX_SUFFIX.length).toBe(POSTGRES_NAME_BYTES);

        const { app } = await composeApp("voltis-live-mail-table-longest", { enabled: true, table: LONGEST_TABLE_NAME });

        const run = await SubprocessApp.runToExit(app.composedRoot, { arguments: ["mail:install-table"], exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS });

        run.expectExitCode(0);
        expect(run.standardOutput).toContain(`Created the mail history table '${harness.schemaName}.${LONGEST_TABLE_NAME}'.`);
        await expectInstalledShape(LONGEST_TABLE_NAME);

        const application = await LiveApp.boot(app.composedRoot);
        const mail = await application.container.resolve(MailManager);
        const ProbeMail = await MailLiveApp.mailClass(app.composedRoot, "ProbeMail");
        const sent = await mail.to("ada@example.test").send(ProbeMail, { note: "long table" });

        expect(await messageIdsIn(LONGEST_TABLE_NAME)).toEqual([sent.messageId]);
    }, CASE_TIMEOUT_MS);

    liveTest("a table name one byte longer fails the boot with MailConfigInvalidError naming mail.history.table, and Postgres shows why: the longer index's name, written for it, is cut to 63 bytes", async () =>
    {
        const { app } = await composeApp("voltis-live-mail-table-too-long", { enabled: true, table: ONE_BYTE_TOO_LONG_TABLE_NAME });

        // A refused boot writes its report to the console; it is read here
        // rather than left in the test run's output.
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => undefined);
        let bootReportLines: readonly string[];
        let refusal: MailConfigInvalidError;

        try
        {
            refusal = await FailureCapture.rejection(async () => await LiveApp.boot(app.composedRoot), MailConfigInvalidError);
        }
        finally
        {
            bootReportLines = consoleErrorSpy.mock.calls.map((call) => String(call[0]));
            consoleErrorSpy.mockRestore();
        }

        expect(refusal.configKeyPath).toBe("mail.history.table");
        expect(refusal.message).toContain("must be at most 47 bytes long");
        expect(bootReportLines.join("\n")).toContain("Mail config value 'mail.history.table' is invalid");
        expect(await tableExists(ONE_BYTE_TOO_LONG_TABLE_NAME)).toBe(false);

        // The SQL an install would run for that name, run by hand: the
        // server keeps the first 63 bytes of the longer index's name, so
        // the index is not the one the SQL names.
        await harness.adminExecuteRaw(MailHistorySchemaSql.render(ONE_BYTE_TOO_LONG_TABLE_NAME));

        const indexNames = (await indexesOf(ONE_BYTE_TOO_LONG_TABLE_NAME)).map((index) => index.name);
        const namedRecordedAtIndex = `${ONE_BYTE_TOO_LONG_TABLE_NAME}${LONGER_INDEX_SUFFIX}`;

        expect(indexNames).toContain(namedRecordedAtIndex.slice(0, POSTGRES_NAME_BYTES));
        expect(indexNames).not.toContain(namedRecordedAtIndex);
    }, CASE_TIMEOUT_MS);
});

describe("the mail history turned on before its table exists", () =>
{
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    liveTest("the app boots, since the boot checks the history's connection and not its table: a mail is still sent, the row it could not write is logged naming mail:install-table, and a prune fails with MailHistoryTableMissingError", async () =>
    {
        const { app, server } = await composeApp("voltis-live-mail-table-missing", { enabled: true });

        const application = await LiveApp.boot(app.composedRoot);
        const logs = LiveApp.captureLogger();
        const mail = await application.container.resolve(MailManager);
        const ProbeMail = await MailLiveApp.mailClass(app.composedRoot, "ProbeMail");

        const sent = await mail.to("ada@example.test").send(ProbeMail, { note: "no table yet" });

        expect((await server.waitForMails(1)).map((received) => received.parsed.subject)).toEqual(["probe no table yet"]);
        expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([expect.objectContaining({ event: "sent", messageId: sent.messageId })]);

        const unwrittenRowRecords = (await recordsCapturedOnChannel(logs, "Mail"))
            .filter((record) => record.message.endsWith(UNWRITTEN_ROW_LOG_PHRASE));

        expect(unwrittenRowRecords).toEqual([expect.objectContaining({
            level: LogLevel.ERROR,
            context: expect.objectContaining({
                messageId: sent.messageId,
                status: "sent",
                table: MailLiveApp.HISTORY_TABLE,
                error: expect.stringContaining(`relation "${MailLiveApp.HISTORY_TABLE}" does not exist`),
            }),
        })]);

        const pruneRefusal = await FailureCapture.rejection(async () => await mail.pruneHistory(), MailHistoryTableMissingError);

        expect(pruneRefusal.tableName).toBe(MailLiveApp.HISTORY_TABLE);
        expect(pruneRefusal.message).toContain("Create it with 'bun voltis mail:install-table'");

        const pruneRun = await SubprocessApp.runToExit(app.composedRoot, { arguments: ["mail:prune"], exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS });

        pruneRun.expectExitCode(1);
        expect(pruneRun.terminalText).toContain("MailHistoryTableMissingError");
        expect(await tableExists(MailLiveApp.HISTORY_TABLE)).toBe(false);
    }, CASE_TIMEOUT_MS);
});
