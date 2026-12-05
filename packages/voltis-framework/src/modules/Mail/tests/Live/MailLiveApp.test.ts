import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";

import { Duration } from "@voltis/modules/DateTime/Duration";
import { MailHistorySchemaSql } from "@voltis/modules/Mail/History/MailHistorySchemaSql";
import { MailManager } from "@voltis/modules/Mail/MailManager";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { MailLiveApp } from "@voltis/modules/Testing/Internal/Mail/MailLiveApp";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";

/**
 * The mail live fixture end to end, as every mail live suite uses it:
 * composed over the harness's database with a mailer on a local mail
 * server, booted in-process with its tables installed to send and queue
 * mail, and served by a real `queue:work` process for the queued mail,
 * every mail event written to the outcomes file by whichever process
 * dispatched it and read back from there, and the mail history's rows
 * read back from its table. If a link fails here, no mail live suite can
 * run.
 *
 * Runs only under the open gate (`bun run test:mail:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "mail_live_app" });

/** A mailer on a port of 127.0.0.1, for the cases that compose an app and send nothing. */
const UNUSED_MAILER = { driver: "smtp", host: LocalSmtpServer.HOST, port: 1 } as const;

/** One complete line of the outcomes file, as `RecordMailOutcomes` writes a mail event. */
function outcomeLine(pid: number, messageId: string): string
{
    return `${JSON.stringify({ pid: pid, event: "sent", messageId: messageId })}\n`;
}

/** Adds one failed row to the history's table `tableName`, recorded `age` before the server's now. */
async function insertHistoryRow(tableName: string, messageId: string, age: string): Promise<void>
{
    await harness.adminExecute(
        `insert into ${harness.qualifiedName(tableName)} `
        + "(id, message_id, mailer, status, mail_class, subject, sender, recipients, attempts, error, recorded_at) "
        + "values (gen_random_uuid(), $1, 'local', 'failed', 'ProbeMail', 'probe', 'Mail Probe <hello@example.test>', "
        + "'{\"to\":[{\"address\":\"ada@example.test\",\"name\":null}],\"cc\":[],\"bcc\":[]}'::jsonb, 2, 'refused', now() - $2::interval)",
        [messageId, age]
    );
}

/** A row as `historyRowsOf()` hands back one `insertHistoryRow()` wrote. */
function historyRowWith(messageId: string): Readonly<Record<string, unknown>>
{
    return {
        message_id: messageId,
        mailer: "local",
        status: "failed",
        mail_class: "ProbeMail",
        subject: "probe",
        sender: "Mail Probe <hello@example.test>",
        recipients: { to: [{ address: "ada@example.test", name: null }], cc: [], bcc: [] },
        attempts: 2,
        error: "refused",
    };
}

/** The tables the test file's schema holds, by name. */
async function tablesInTheFileSchema(): Promise<readonly string[]>
{
    const result = await harness.adminExecute(
        "select table_name from information_schema.tables where table_schema = $1 order by table_name",
        [harness.schemaName]
    );

    return result.rows.map((row) => String(row["table_name"]));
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

describe("MailLiveApp", () =>
{
    // Registered first, so a worker serving from a composed root is killed
    // before LiveApp's teardown removes the root.
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    liveTest("a mail sent in-process reaches the local server, and its MailSentEvent is written to the outcomes file by this process", async () =>
    {
        const server = await LocalSmtpServer.start();
        const { app, mail } = await MailLiveApp.boot(harness, { applicationName: "voltis-live-mail-app-send", mailers: { local: server.mailerConfig() } });
        const ProbeMail = await MailLiveApp.mailClass(app.composedRoot, "ProbeMail");

        const sent = await mail.to("ada@example.test").send(ProbeMail, { note: "in-process" });
        const [received] = await server.waitForMails(1);

        expect(received?.parsed.subject).toBe("probe in-process");
        expect(received?.envelopeSender).toBe("hello@example.test");
        expect(MailLiveApp.onlyOutcomeIn(app.outcomesFile)).toEqual(expect.objectContaining({
            event: "sent",
            pid: process.pid,
            messageId: sent.messageId,
            mailer: "local",
            mailClass: "ProbeMail",
            to: ["ada@example.test"],
        }));
    });

    liveTest("a mail queued in-process on the database connection is sent by a spawned worker, which writes its MailSentEvent", async () =>
    {
        const server = await LocalSmtpServer.start();
        const { app, mail } = await MailLiveApp.boot(harness, { applicationName: "voltis-live-mail-app-queue", mailers: { local: server.mailerConfig() } });
        const ProbeMail = await MailLiveApp.mailClass(app.composedRoot, "ProbeMail");

        await mail.to("ada@example.test").queue(ProbeMail, { note: "queued" });

        expect(server.mails).toEqual([]);

        const worker = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=1"]);

        expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
        expect((await server.waitForMails(1)).map((received) => received.parsed.subject)).toEqual(["probe queued"]);
        expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([
            expect.objectContaining({ event: "sent", pid: worker.pid, mailClass: "ProbeMail" }),
        ]);
    });

    liveTest.each([
        ["off", { enabled: false }, ["failed_jobs", "finished_jobs", "job_schedules", "jobs"]],
        ["on", { enabled: true }, ["failed_jobs", "finished_jobs", "job_schedules", "jobs", "mail_history"]],
    ] as const)("boot() installs the database queue connection's tables in the test file's schema, and the mail history's table only when the history is %s", async (label, history, expectedTables) =>
    {
        expect(await tablesInTheFileSchema()).toEqual([]);

        const booted = await MailLiveApp.boot(harness, { applicationName: `voltis-live-mail-app-boot-${label}`, mailers: { local: UNUSED_MAILER }, history: history });

        expect(await tablesInTheFileSchema()).toEqual(expectedTables);
        // What boot() hands back is the booted app's own, as its container resolves it.
        expect(await booted.application.container.resolve(MailManager)).toBe(booted.mail);
        expect(await booted.application.container.resolve(QueueManager)).toBe(booted.queues);
    });

    liveTest("mailClass() and jobClass() load a class from the composed root, and name a class the fixture does not have", async () =>
    {
        const app = await MailLiveApp.compose(harness, { applicationName: "voltis-live-mail-app-classes", mailers: { local: UNUSED_MAILER } });
        const SendPlainProbeMailJob = await MailLiveApp.jobClass(app.composedRoot, "SendPlainProbeMailJob");

        expect((await MailLiveApp.mailClass(app.composedRoot, "RetryingProbeMail")).maxAttempts).toBe(3);
        expect(SendPlainProbeMailJob.prototype).toHaveProperty("handle");
        await expect(MailLiveApp.mailClass(app.composedRoot, "MissingMail")).rejects.toThrow("has no mail class 'MissingMail'");
        await expect(MailLiveApp.jobClass(app.composedRoot, "MissingJob")).rejects.toThrow("has no job 'MissingJob'");
    });

    liveTest("compose() refuses a setting that is not plain data, naming where it is, since config/mail.ts is written as JSON", async () =>
    {
        await expect(MailLiveApp.compose(harness, {
            applicationName: "voltis-live-mail-app-refused",
            mailers: { local: { ...UNUSED_MAILER, connectTimeout: Duration.ofSeconds(1) } },
        })).rejects.toThrow("'mail.mailers.local.connectTimeout' cannot hold a value that is not plain data");
    });

    liveTest("outcomesIn() reads every complete line and leaves a line still being written for a later read", async () =>
    {
        const app = await MailLiveApp.compose(harness, { applicationName: "voltis-live-mail-app-lines", mailers: { local: UNUSED_MAILER } });

        appendFileSync(app.outcomesFile, `${outcomeLine(1, "<a@example.test>")}{"pid": 2, "ev`);

        expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([{ pid: 1, event: "sent", messageId: "<a@example.test>" }]);
    });

    liveTest("onlyOutcomeIn() hands back the one mail event the file holds, and fails naming how many it found when it holds none or two", async () =>
    {
        const app = await MailLiveApp.compose(harness, { applicationName: "voltis-live-mail-app-only", mailers: { local: UNUSED_MAILER } });

        expect(() => MailLiveApp.onlyOutcomeIn(app.outcomesFile)).toThrow("Expected one mail event in the outcomes file, found 0");

        appendFileSync(app.outcomesFile, outcomeLine(1, "<first@example.test>"));

        expect(MailLiveApp.onlyOutcomeIn(app.outcomesFile)).toEqual({ pid: 1, event: "sent", messageId: "<first@example.test>" });

        appendFileSync(app.outcomesFile, outcomeLine(2, "<second@example.test>"));

        expect(() => MailLiveApp.onlyOutcomeIn(app.outcomesFile)).toThrow("Expected one mail event in the outcomes file, found 2");
    });

    liveTest("waitForOutcomes() resolves once the file holds the count asked for, with every event written by then, and fails naming the count when the limit passes first", async () =>
    {
        const app = await MailLiveApp.compose(harness, { applicationName: "voltis-live-mail-app-wait", mailers: { local: UNUSED_MAILER } });

        const writeTheSecondEvent = (): void =>
        {
            appendFileSync(app.outcomesFile, outcomeLine(2, "<second@example.test>"));
        };

        appendFileSync(app.outcomesFile, outcomeLine(1, "<first@example.test>"));
        // Written a moment later, as by another process.
        setTimeout(writeTheSecondEvent, 50);

        const outcomes = await MailLiveApp.waitForOutcomes(app.outcomesFile, 2, 2_000);

        expect(outcomes.map((outcome) => outcome.messageId)).toEqual(["<first@example.test>", "<second@example.test>"]);
        await expect(MailLiveApp.waitForOutcomes(app.outcomesFile, 3, 100)).rejects.toThrow(
            "Timed out after 100ms waiting until the outcomes file holds 3 mail event(s)."
        );
    });

    liveTest("historyRowsOf() reads every row of the mail history's table in the test file's schema, oldest first, with every column but the row's id and its time, from the default table or from the table named", async () =>
    {
        const archiveTable = "mail_history_archive";

        await harness.adminExecuteRaw(MailHistorySchemaSql.render(MailLiveApp.HISTORY_TABLE));
        await harness.adminExecuteRaw(MailHistorySchemaSql.render(archiveTable));
        // The newer row is written first, so only the order the read asks
        // for puts the older one ahead of it.
        await insertHistoryRow(MailLiveApp.HISTORY_TABLE, "<newer@example.test>", "0 seconds");
        await insertHistoryRow(MailLiveApp.HISTORY_TABLE, "<older@example.test>", "1 hour");
        await insertHistoryRow(archiveTable, "<archived@example.test>", "0 seconds");

        expect(await MailLiveApp.historyRowsOf(harness)).toEqual([
            historyRowWith("<older@example.test>"),
            historyRowWith("<newer@example.test>"),
        ]);
        expect(await MailLiveApp.historyRowsOf(harness, archiveTable)).toEqual([historyRowWith("<archived@example.test>")]);
    });
});
