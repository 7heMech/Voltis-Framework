import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { Duration } from "#voltis/modules/DateTime/Duration";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import type { MailHistoryConfig } from "#voltis/modules/Mail/Config/MailConfig";
import { MailContentProblem } from "#voltis/modules/Mail/Enums/MailContentProblem";
import { MailContentError } from "#voltis/modules/Mail/Errors/MailContentError";
import { MailTransportError } from "#voltis/modules/Mail/Errors/MailTransportError";
import { QueueValueDomain } from "#voltis/modules/Queue/Internal/QueueValueDomain";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { LiveApp } from "#voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { backendWaitingOnLock } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { recordsCapturedOnChannel } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { LocalSmtpServer } from "#voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { MailLiveApp } from "#voltis/modules/Testing/Internal/Mail/MailLiveApp";
import type { BootedMailLiveApp } from "#voltis/modules/Testing/Internal/Mail/MailLiveApp";
import { SubprocessApp } from "#voltis/modules/Testing/Internal/Process/SubprocessApp";
import { QueueLiveApp } from "#voltis/modules/Testing/Internal/Queue/QueueLiveApp";

/**
 * The mail history on real Postgres, with the mail live fixture's history
 * turned on: the row each outcome of a `send()` in this process writes,
 * and the row a real `queue:work` process writes for a queued mail it
 * sent, read back column by column; that a mail's row is written before
 * its event is dispatched; a row the database refuses; `mail:prune`
 * deleting the rows older than the retention; and the hourly prune as one
 * of the framework's jobs, queued by a starting worker for the run it
 * missed, and run by it. The rows of a queued mail that failed, or whose
 * outcome is unknown, are read in `QueuedMailWorkersLive.test.ts`, beside
 * the worker runs that write them.
 *
 * Runs only under the open gate (`bun run test:mail:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "mail_history_rows" });

/** The sender `config/mail.ts` of the mail live fixture names, as the history writes it. */
const CONFIGURED_SENDER: string = "Mail Probe <hello@example.test>";

/** The key the framework's prune of the mail history is registered under, which its rows carry. */
const PRUNE_JOB_KEY: string = "voltis#PruneMailHistoryJob";

/** Every column of the history's table, in the order the table declares them. */
const HISTORY_COLUMNS: readonly string[] = [
    "id", "message_id", "mailer", "status", "mail_class", "subject", "sender", "recipients", "attempts", "error", "recorded_at",
];

/**
 * The first key of the advisory lock a case holds to keep each insert into
 * the history waiting until the case lets it go; the second is the file's
 * schema name.
 */
const HELD_INSERT_LOCK_NAMESPACE: string = "voltis-live-mail-history-held-insert";

/** What the trigger that refuses every row of the history raises. */
const REFUSED_ROW_TEXT: string = "this case refuses every row of the mail history";

/** The start of the message the history logs for a row it could not write. */
const UNWRITTEN_ROW_LOG_START: string = "A mail's outcome could not be written to the mail history.";

/** What a worker logs when it queues a scheduled run that came due while no worker had queued it. */
const CAUGHT_UP_LOG_FRAGMENT: string = "so it is queued now";

/** How long a run of `mail:prune` may take to exit: a boot and a prune. */
const COMMAND_EXIT_TIMEOUT_MS: number = 15_000;

/** How long a worker spawned with `QueueLiveApp.startWorker()` may take to report it is taking jobs, which `SubprocessApp` bounds. */
const WORKER_READY_WAIT_MS: number = 30_000;

/** How long `waitForExit()` waits for a worker when given no limit. */
const WORKER_EXIT_WAIT_MS: number = 20_000;

/** Room for the app's boot in this process and the case's own reads, beside the waits each case's timeout adds up. */
const BOOT_AND_READS_MS: number = 15_000;

/** The time a case with one spawned worker may take: every wait it makes, at its bound. */
const ONE_WORKER_CASE_TIMEOUT_MS: number =
    QueueLiveApp.LONGEST_HOUR_TURN_WAIT_MS + WORKER_READY_WAIT_MS + WORKER_EXIT_WAIT_MS + BOOT_AND_READS_MS;

/** The time the `mail:prune` case may take: two runs of the command at their bound. */
const PRUNE_COMMAND_CASE_TIMEOUT_MS: number = 2 * COMMAND_EXIT_TIMEOUT_MS + BOOT_AND_READS_MS;

/** The time a case that sends in this process may take: its boot, and the local server's waits. */
const IN_PROCESS_CASE_TIMEOUT_MS: number = 30_000;

/**
 * Boots the mail live app in this process with two mailers, `local` on
 * `server` (the default) and `closed` on a port nothing listens on, and
 * the history as `history` says, on by default, with the queue's tables
 * and the history's installed in the test file's schema, which each case
 * starts from empty.
 */
async function bootWithHistory(
    server: LocalSmtpServer,
    applicationName: string,
    history: MailHistoryConfig = { enabled: true }
): Promise<BootedMailLiveApp>
{
    return await MailLiveApp.boot(harness, {
        applicationName: applicationName,
        mailers: {
            local: server.mailerConfig(),
            closed: await LocalSmtpServer.closedPortMailerConfig(),
        },
        history: history,
    });
}

/**
 * How many rows the finished jobs table holds, the framework's own jobs
 * among them: in the prune's case, the prune is the one job a worker runs.
 */
async function finishedJobCount(): Promise<number>
{
    const result = await harness.adminExecute(
        `select count(*)::int as row_count from ${QueueLiveApp.wholeTableOf(harness, "finished_jobs")}`
    );

    return (result.rows[0] as { readonly row_count: number }).row_count;
}

/** The message id of every row of the history, oldest first. */
async function historyMessageIds(): Promise<readonly string[]>
{
    return (await MailLiveApp.historyRowsOf(harness)).map((row) => String(row["message_id"]));
}

/** Adds `count` rows recorded `age` before the server's now, each with a message id made from `label` and its number. */
async function seedHistoryRows(label: string, count: number, age: string): Promise<void>
{
    await harness.adminExecute(
        `insert into ${harness.qualifiedName(MailLiveApp.HISTORY_TABLE)} (id, message_id, mailer, status, recipients, attempts, recorded_at) `
        + "select gen_random_uuid(), '<' || $1 || '-' || series || '@example.test>', 'local', 'sent', "
        + "'{\"to\":[],\"cc\":[],\"bcc\":[]}'::jsonb, 1, now() - $2::interval from generate_series(1, $3::int) as series",
        [label, age, count]
    );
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

describe("the mail history — the row a send() in this process writes", () =>
{
    // Registered first, so a worker serving from a composed root is killed
    // before LiveApp's teardown removes the root.
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    liveTest("a sent mail leaves one row: sent, its message id, mailer, class and subject, the sender as an inbox shows it, every recipient list as written, one attempt, no error, and the time the send wrote it", async () =>
    {
        const server = await LocalSmtpServer.start();
        const { app, mail } = await bootWithHistory(server, "voltis-live-mail-history-sent");
        const ProbeMail = await MailLiveApp.mailClass(app.composedRoot, "ProbeMail");

        const sendStartedAtMs = Date.now();
        const sent = await mail
            .to({ address: "ada@example.test", name: "Ada Lovelace 🙂" })
            .cc("grace@example.test")
            .bcc({ address: "zoe@example.test", name: "Zoë" })
            .send(ProbeMail, { note: "café 🙂" });
        const sendReturnedAtMs = Date.now();

        expect((await server.waitForMails(1)).map((received) => received.parsed.subject)).toEqual(["probe café 🙂"]);
        expect(await MailLiveApp.historyRowsOf(harness)).toEqual([{
            message_id: sent.messageId,
            mailer: "local",
            status: "sent",
            mail_class: "ProbeMail",
            subject: "probe café 🙂",
            sender: CONFIGURED_SENDER,
            recipients: {
                to: [{ address: "ada@example.test", name: "Ada Lovelace 🙂" }],
                cc: [{ address: "grace@example.test", name: null }],
                bcc: [{ address: "zoe@example.test", name: "Zoë" }],
            },
            attempts: 1,
            error: null,
        }]);

        // The row holds these columns and no others, so no body. Its time
        // is this process's clock when the row was written, read against
        // the same clock, so a difference between this machine's clock
        // and the database server's cannot move it.
        const wholeRow = await harness.adminExecute(
            `select *, (extract(epoch from recorded_at) * 1000)::float8 as recorded_at_ms from ${harness.qualifiedName(MailLiveApp.HISTORY_TABLE)}`
        );
        const recordedAtMs = Number(wholeRow.rows[0]?.["recorded_at_ms"]);

        expect(Object.keys(wholeRow.rows[0] ?? {})).toEqual([...HISTORY_COLUMNS, "recorded_at_ms"]);
        expect(recordedAtMs).toBeGreaterThanOrEqual(sendStartedAtMs);
        expect(recordedAtMs).toBeLessThanOrEqual(sendReturnedAtMs);
    }, IN_PROCESS_CASE_TIMEOUT_MS);

    liveTest("a send() its mailer could not hand to a server leaves a failed row with its subject, the sender it was settled with, one attempt and the transport error it threw", async () =>
    {
        const server = await LocalSmtpServer.start();
        const { app, mail } = await bootWithHistory(server, "voltis-live-mail-history-closed");
        const ProbeMail = await MailLiveApp.mailClass(app.composedRoot, "ProbeMail");

        const failure = await FailureCapture.rejection(
            async () => await mail.mailer("closed").to("ada@example.test").send(ProbeMail, { note: "closed port" }),
            MailTransportError
        );
        const failedEvent = MailLiveApp.onlyOutcomeIn(app.outcomesFile);

        expect(failure.message).toContain("connect ECONNREFUSED");
        expect(await MailLiveApp.historyRowsOf(harness)).toEqual([{
            message_id: failedEvent.messageId,
            mailer: "closed",
            status: "failed",
            mail_class: "ProbeMail",
            subject: "probe closed port",
            sender: CONFIGURED_SENDER,
            recipients: { to: [{ address: "ada@example.test", name: null }], cc: [], bcc: [] },
            attempts: 1,
            error: failure.message,
        }]);
    }, IN_PROCESS_CASE_TIMEOUT_MS);

    liveTest("a send() whose mail could not be built leaves a failed row with no subject and no sender, saying why it was refused, and nothing reaches the server", async () =>
    {
        const server = await LocalSmtpServer.start();
        const { app, mail } = await bootWithHistory(server, "voltis-live-mail-history-unbuilt");
        const UnbuildableProbeMail = await MailLiveApp.mailClass(app.composedRoot, "UnbuildableProbeMail");

        const failure = await FailureCapture.rejection(
            async () => await mail.to("ada@example.test").send(UnbuildableProbeMail, { note: "unbuilt" }),
            MailContentError
        );
        const failedEvent = MailLiveApp.onlyOutcomeIn(app.outcomesFile);

        expect(failure.problem).toBe(MailContentProblem.EmptySubject);
        expect(await MailLiveApp.historyRowsOf(harness)).toEqual([{
            message_id: failedEvent.messageId,
            mailer: "local",
            status: "failed",
            mail_class: "UnbuildableProbeMail",
            subject: null,
            sender: null,
            recipients: { to: [{ address: "ada@example.test", name: null }], cc: [], bcc: [] },
            attempts: 1,
            error: failure.message,
        }]);
        expect(server.mails).toEqual([]);
    }, IN_PROCESS_CASE_TIMEOUT_MS);
});

describe("the mail history — the row a queue worker writes", () =>
{
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    liveTest("a queued mail a worker sent leaves a sent row with its subject and the configured sender, written by that worker", async () =>
    {
        const server = await LocalSmtpServer.start();
        const { app, mail } = await bootWithHistory(server, "voltis-live-mail-history-queued");
        const ProbeMail = await MailLiveApp.mailClass(app.composedRoot, "ProbeMail");

        await mail.to("ada@example.test").queue(ProbeMail, { note: "queued" });
        expect(await MailLiveApp.historyRowsOf(harness)).toEqual([]);

        const worker = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=1"]);

        expect(await worker.waitForExit(WORKER_EXIT_WAIT_MS)).toEqual({ exitCode: 0, signalCode: null });

        const sentEvent = MailLiveApp.onlyOutcomeIn(app.outcomesFile);

        expect(sentEvent).toEqual(expect.objectContaining({ event: "sent", pid: worker.pid }));
        expect(await MailLiveApp.historyRowsOf(harness)).toEqual([{
            message_id: sentEvent.messageId,
            mailer: "local",
            status: "sent",
            mail_class: "ProbeMail",
            subject: "probe queued",
            sender: CONFIGURED_SENDER,
            recipients: { to: [{ address: "ada@example.test", name: null }], cc: [], bcc: [] },
            attempts: 1,
            error: null,
        }]);
    }, ONE_WORKER_CASE_TIMEOUT_MS);
});

describe("the mail history — when the row is written, and when it cannot be", () =>
{
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    liveTest("a mail's row is written before its event is dispatched: while the row's insert waits on a lock, the mail is at the server and its event is not in the outcomes file, and the event follows once the row stands", async () =>
    {
        const applicationName = "voltis-live-mail-history-order";
        const server = await LocalSmtpServer.start();
        const { app, mail } = await bootWithHistory(server, applicationName);
        const ProbeMail = await MailLiveApp.mailClass(app.composedRoot, "ProbeMail");
        const lockKeys = [HELD_INSERT_LOCK_NAMESPACE, harness.schemaName];
        const waitingFunction = harness.qualifiedName("wait_for_held_insert_lock");

        // Every insert into the history waits for the lock this case holds.
        await harness.adminExecuteRaw(`
            create function ${waitingFunction}() returns trigger language plpgsql as $$
            begin
                perform pg_advisory_xact_lock(hashtext('${HELD_INSERT_LOCK_NAMESPACE}'), hashtext('${harness.schemaName}'));
                return new;
            end
            $$;
            create trigger wait_for_held_insert_lock before insert on ${harness.qualifiedName(MailLiveApp.HISTORY_TABLE)}
                for each row execute function ${waitingFunction}();
        `);

        const lockHolder = await harness.openConnection();

        try
        {
            await lockHolder.execute({ text: "select pg_advisory_lock(hashtext($1), hashtext($2))", parameters: lockKeys });

            const sending = mail.to("ada@example.test").send(ProbeMail, { note: "ordered" });
            const waitingBackend = await backendWaitingOnLock(harness, applicationName);

            expect(waitingBackend.query).toContain(`insert into "${MailLiveApp.HISTORY_TABLE}"`);
            expect((await server.waitForMails(1)).map((received) => received.parsed.subject)).toEqual(["probe ordered"]);
            expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([]);

            await lockHolder.execute({ text: "select pg_advisory_unlock(hashtext($1), hashtext($2))", parameters: lockKeys });

            const sent = await sending;

            expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([expect.objectContaining({ event: "sent", messageId: sent.messageId })]);
            expect(await historyMessageIds()).toEqual([sent.messageId]);
        }
        finally
        {
            await lockHolder.close();
        }
    }, IN_PROCESS_CASE_TIMEOUT_MS);

    liveTest("a row the database refuses to write is logged on the Mail channel with the mail's id and the database's message, and the mail is still sent and its event dispatched", async () =>
    {
        const server = await LocalSmtpServer.start();
        const { app, mail } = await bootWithHistory(server, "voltis-live-mail-history-refused-row");
        const logs = LiveApp.captureLogger();
        const ProbeMail = await MailLiveApp.mailClass(app.composedRoot, "ProbeMail");
        const refusingFunction = harness.qualifiedName("refuse_history_row");

        await harness.adminExecuteRaw(`
            create function ${refusingFunction}() returns trigger language plpgsql as $$
            begin
                raise exception '${REFUSED_ROW_TEXT}';
            end
            $$;
            create trigger refuse_history_row before insert on ${harness.qualifiedName(MailLiveApp.HISTORY_TABLE)}
                for each row execute function ${refusingFunction}();
        `);

        const sent = await mail.to("ada@example.test").send(ProbeMail, { note: "row refused" });

        expect((await server.waitForMails(1)).map((received) => received.parsed.subject)).toEqual(["probe row refused"]);
        expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([expect.objectContaining({ event: "sent", messageId: sent.messageId })]);
        expect(await MailLiveApp.historyRowsOf(harness)).toEqual([]);

        const unwrittenRowRecords = (await recordsCapturedOnChannel(logs, "Mail"))
            .filter((record) => record.message.startsWith(UNWRITTEN_ROW_LOG_START));

        expect(unwrittenRowRecords).toEqual([expect.objectContaining({
            level: LogLevel.ERROR,
            context: expect.objectContaining({
                messageId: sent.messageId,
                status: "sent",
                table: MailLiveApp.HISTORY_TABLE,
                error: expect.stringContaining(REFUSED_ROW_TEXT),
            }),
        })]);
    }, IN_PROCESS_CASE_TIMEOUT_MS);
});

describe("the mail history — pruning old rows", () =>
{
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    // The ages are written in hours, as the retention is counted: thirty
    // days of twenty-four hours each. An age in days would be counted in
    // the database session's calendar days, which a change of clocks in
    // its time zone makes an hour longer or shorter.
    liveTest("mail:prune deletes every row recorded longer ago than the thirty days' retention, 12,000 of them, keeps a row a minute short of it and today's, and a second run finds none to delete", async () =>
    {
        const server = await LocalSmtpServer.start();
        const { app } = await bootWithHistory(server, "voltis-live-mail-history-prune");

        await seedHistoryRows("past-retention", 12_000, "720 hours 1 minute");
        await seedHistoryRows("a-minute-short", 1, "719 hours 59 minutes");
        await seedHistoryRows("today", 1, "0 seconds");

        const pruneRun = await SubprocessApp.runToExit(app.composedRoot, { arguments: ["mail:prune"], exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS });

        pruneRun.expectExitCode(0);
        expect(pruneRun.standardOutput).toContain("Deleted 12000 old row(s) of the mail history.");
        expect(await historyMessageIds()).toEqual(["<a-minute-short-1@example.test>", "<today-1@example.test>"]);

        const secondRun = await SubprocessApp.runToExit(app.composedRoot, { arguments: ["mail:prune"], exitTimeoutMs: COMMAND_EXIT_TIMEOUT_MS });

        secondRun.expectExitCode(0);
        expect(secondRun.standardOutput).toContain("There were no old rows of the mail history to delete.");
        expect(await historyMessageIds()).toEqual(["<a-minute-short-1@example.test>", "<today-1@example.test>"]);
    }, PRUNE_COMMAND_CASE_TIMEOUT_MS);

    liveTest("the hourly prune, scheduled once on the database queue connection the history names and on the framework's queue, is queued by a starting worker for the run it missed, and that worker deletes the rows past the retention and keeps the rest", async () =>
    {
        await QueueLiveApp.waitUntilClearOfTheHourTurn();

        const server = await LocalSmtpServer.start();
        // The fixture's default queue connection is `sync`, where no worker
        // could run a schedule, so the history names the database one.
        const { app, queues } = await bootWithHistory(server, "voltis-live-mail-history-prune-job", {
            enabled: true,
            prune: { queueConnection: "database" },
        });
        const pruneEntries = queues.scheduleEntriesFor("database").filter((entry) => entry.work.classKey === PRUNE_JOB_KEY);

        expect(pruneEntries.map((entry) => ({
            work: entry.work,
            expression: entry.occurrences.expression,
            timeZone: entry.occurrences.timeZone,
        }))).toEqual([{
            work: {
                kind: "framework",
                classKey: PRUNE_JOB_KEY,
                className: "PruneMailHistoryJob",
                encodedPayload: null,
                options: expect.objectContaining({
                    connection: "database",
                    queue: QueueValueDomain.INTERNAL_QUEUE_NAME,
                    maxAttempts: 1,
                    timeoutMs: Duration.ofMinutes(10).toMilliseconds(),
                }),
            },
            expression: "0 * * * *",
            timeZone: "UTC",
        }]);

        await seedHistoryRows("past-retention", 3, "31 days");
        await seedHistoryRows("within-retention", 2, "29 days");
        // The last run any worker queued was two hours before the hour just
        // gone, so a starting worker finds that hour's run missed.
        await harness.adminExecute(
            `insert into ${harness.qualifiedName("job_schedules")} (task, job, last_run_due_at) values ($1, $2, date_trunc('hour', now()) - interval '2 hours')`,
            [pruneEntries[0]?.taskKey ?? null, PRUNE_JOB_KEY]
        );

        const worker = await QueueLiveApp.startWorker(app.composedRoot);

        expect(await QueueLiveApp.stopWorkerOnce(
            worker,
            async () => await finishedJobCount() === 1,
            "the worker has run the prune",
            WORKER_EXIT_WAIT_MS
        )).toEqual({ exitCode: 0, signalCode: null });
        expect(QueueLiveApp.logLinesOf(worker)
            .filter((line) => line.message.includes(CAUGHT_UP_LOG_FRAGMENT))
            .map((line) => line.context["job"])).toEqual(["PruneMailHistoryJob"]);
        expect(await historyMessageIds()).toEqual(["<within-retention-1@example.test>", "<within-retention-2@example.test>"]);

        const finishedFrameworkJobs = await harness.adminExecute(`select kind, queue, job, attempts from ${QueueLiveApp.wholeTableOf(harness, "finished_jobs")}`);

        expect(finishedFrameworkJobs.rows).toEqual([{ kind: "framework", queue: QueueValueDomain.INTERNAL_QUEUE_NAME, job: PRUNE_JOB_KEY, attempts: 1 }]);
        expect((await harness.adminExecute(`select count(*)::int as waiting from ${QueueLiveApp.wholeTableOf(harness, "jobs")}`)).rows).toEqual([{ waiting: 0 }]);
    }, ONE_WORKER_CASE_TIMEOUT_MS);
});
