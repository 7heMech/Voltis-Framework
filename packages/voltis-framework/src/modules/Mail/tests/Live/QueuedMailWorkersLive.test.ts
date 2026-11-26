import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { join as joinPath } from "node:path";

import type { SmtpMailerConfig } from "@voltis/modules/Mail/Config/MailConfig";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { waitForValue } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { MailLiveApp } from "@voltis/modules/Testing/Internal/Mail/MailLiveApp";
import type { BootedMailLiveApp } from "@voltis/modules/Testing/Internal/Mail/MailLiveApp";
import { RunningProcesses } from "@voltis/modules/Testing/Internal/Process/RunningProcesses";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";
import type { JobRowTable } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";

/**
 * Queued mail as real `queue:work` processes send it, on real Postgres,
 * to a mail server on the machine: how many attempts a mail gets, from
 * the module's default, the mail class and the call, how a worker treats
 * a mail the server refused, permanently or temporarily, an attachment
 * the worker reads from its own disk, a worker killed while it was
 * sending, a send stopped by the attempt's timeout, a failed mail put
 * back with `queue:retry --force`, and a worker that serves another queue.
 * The cases of a mail that failed after its attempts, a mail the server
 * refused and a worker lost while sending run with the mail history on,
 * and read the row the worker wrote for the mail beside its job's row.
 *
 * Every mail is queued from the app booted in this process, and every
 * mail event is read from the outcomes file, which names the process that
 * dispatched it. Each case starts from an empty schema of the file's own.
 *
 * Runs only under the open gate (`bun run test:mail:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "mail_queued_workers" });

/** The keys the jobs tables hold for the framework jobs that carry a mail: one attempt, and more than one. */
const DELIVER_ONCE_JOB_KEY: string = "voltis#DeliverQueuedMailOnceJob";
const DELIVER_WITH_RETRIES_JOB_KEY: string = "voltis#DeliverQueuedMailJob";

/** How long a case waits for a mail event a spawned worker writes, or for a row a worker moves. */
const OUTCOME_WAIT_MS: number = 15_000;

/** Room for a case's boot, its workers' starts and exits, a lease's lapse and the case's own reads. */
const WORKERS_AND_READS_MS: number = 60_000;

/** The time a case with spawned workers may take: the wait for the turn of the hour at its longest, and the case's own work. */
const WORKER_CASE_TIMEOUT_MS: number = QueueLiveApp.LONGEST_HOUR_TURN_WAIT_MS + WORKERS_AND_READS_MS;

/** The bytes of the file a worker attaches: control bytes, high bytes and UTF-8 text, so nothing on the way may treat it as text. */
const ATTACHMENT_BYTES: Uint8Array = new Uint8Array([
    0x00, 0x01, 0x0d, 0x0a, 0x7f, 0x80, 0xfe, 0xff,
    ...new TextEncoder().encode("caf\u00e9 \u{1F642}\r\n.\r\n"),
]);

/**
 * The mail live app with one mailer, `local`, booted in this process with
 * the queue's tables installed in the file's schema, which each case
 * starts from empty. With `keepsHistory`, the mail history is on and its
 * table is installed too.
 */
async function bootWith(
    mailerConfig: SmtpMailerConfig,
    applicationName: string,
    options: { readonly keepsHistory?: boolean } = {}
): Promise<BootedMailLiveApp>
{
    return await MailLiveApp.boot(harness, {
        applicationName: applicationName,
        mailers: { local: mailerConfig },
        history: { enabled: options.keepsHistory === true },
    });
}

/** The attempts of each failed and finished job of the application's own queues, by table. */
async function settledAttempts(): Promise<{ readonly failed: readonly unknown[]; readonly finished: readonly unknown[] }>
{
    const attemptsIn = async (table: JobRowTable): Promise<readonly unknown[]> =>
    {
        const rows = await QueueLiveApp.applicationRowsOf(harness, table, { columns: ["attempts"], orderBy: "id" });

        return rows.map((row) => row["attempts"]);
    };

    return { failed: await attemptsIn("failed_jobs"), finished: await attemptsIn("finished_jobs") };
}

/** The application's own rows of the failed jobs table: what failed, how, and after how many attempts. */
async function failedMailRows(): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    return await QueueLiveApp.applicationRowsOf(harness, "failed_jobs", {
        columns: ["id", "job", "failure_kind", "error_class", "error_message", "attempts"],
        orderBy: "failed_at, id",
    });
}

/** The application's own rows of the jobs table: each mail still waiting or running, by the note it was queued with. */
async function waitingMailRows(): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    return await QueueLiveApp.applicationRowsOf(harness, "jobs", {
        columns: ["payload #>> '{mail,props,note}' as note", "queue", "attempts", "reserved_by", "started_at is not null as has_started"],
        orderBy: "created_at, id",
    });
}

/**
 * The start of each message a worker logged for a failed attempt at a
 * mail, up to the error it repeats: which attempt it was, of how many,
 * and whether the mail will be tried again.
 */
function failedAttemptLinesOf(worker: SubprocessApp): readonly string[]
{
    return QueueLiveApp.logLinesOf(worker)
        .map((line) => line.message)
        .filter((message) => message.includes(" failed on "))
        .map((message) => message.slice(0, message.indexOf(":")));
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

// A fresh schema for each case also clears the schedule's record, so the
// first worker of each case records the hourly prune's schedule afresh,
// rather than finding a run missed since an earlier case's workers
// stopped and queueing it.
beforeEach(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.resetFileSchemas();
});

afterAll(async () =>
{
    await harness.stop();
});

describe("Queued mail, as real workers send it", () =>
{
    // Registered first, so a worker serving from a composed root is killed
    // before LiveApp's teardown removes the root.
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    describe("how many attempts a mail gets", () =>
    {
        liveTest("a mail queued with the module's defaults gets one attempt: sent to a closed port, it fails once, the worker reports it as a transport failure, and it is not tried again", async () =>
        {
            await QueueLiveApp.waitUntilClearOfTheHourTurn();

            const { app, mail } = await bootWith(await LocalSmtpServer.closedPortMailerConfig(), "voltis-live-mail-one-attempt");
            const ProbeMail = await MailLiveApp.mailClass(app.composedRoot, "ProbeMail");

            await mail.to("ada@example.test").queue(ProbeMail, { note: "one attempt" });

            const worker = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=1"]);

            expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            expect(await failedMailRows()).toEqual([
                expect.objectContaining({ job: DELIVER_ONCE_JOB_KEY, failure_kind: "failed", error_class: "MailTransportError", attempts: 1 }),
            ]);
            expect(await waitingMailRows()).toEqual([]);
            // A queued mail's failure is reported from what was queued, so
            // it names the mail class and carries no subject.
            expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([
                expect.objectContaining({ event: "failed", reason: "transport", pid: worker.pid, mailClass: "ProbeMail", subject: null }),
            ]);
        }, WORKER_CASE_TIMEOUT_MS);

        liveTest("a mail class that asks for three attempts is tried three times against a closed port, each failed attempt logged by the worker with what comes next, and the mail is reported failed once and kept in the mail history as one failed row of three attempts", async () =>
        {
            await QueueLiveApp.waitUntilClearOfTheHourTurn();

            const { app, mail } = await bootWith(await LocalSmtpServer.closedPortMailerConfig(), "voltis-live-mail-three-attempts", { keepsHistory: true });
            const RetryingProbeMail = await MailLiveApp.mailClass(app.composedRoot, "RetryingProbeMail");

            await mail.to("ada@example.test").queue(RetryingProbeMail, { note: "three attempts" });

            const worker = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=3"]);

            expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            expect(await failedMailRows()).toEqual([
                expect.objectContaining({ job: DELIVER_WITH_RETRIES_JOB_KEY, failure_kind: "failed", error_class: "MailTransportError", attempts: 3 }),
            ]);
            expect(await waitingMailRows()).toEqual([]);
            expect(failedAttemptLinesOf(worker)).toEqual([
                "Job 'DeliverQueuedMailJob' failed on attempt 1 of 3, so it will be retried",
                "Job 'DeliverQueuedMailJob' failed on attempt 2 of 3, so it will be retried",
                "Job 'DeliverQueuedMailJob' failed on its last attempt, 3 of 3, so it will not be retried",
            ]);
            expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([
                expect.objectContaining({ event: "failed", reason: "transport", pid: worker.pid, mailClass: "RetryingProbeMail" }),
            ]);

            // The worker reports the failure from what was queued, which
            // holds no subject, and a sender only when the call named one.
            const failedEvent = MailLiveApp.onlyOutcomeIn(app.outcomesFile);
            const historyRows = await MailLiveApp.historyRowsOf(harness);

            expect(historyRows).toEqual([{
                message_id: failedEvent.messageId,
                mailer: "local",
                status: "failed",
                mail_class: "RetryingProbeMail",
                subject: null,
                sender: null,
                recipients: { to: [{ address: "ada@example.test", name: null }], cc: [], bcc: [] },
                attempts: 3,
                error: failedEvent["errorMessage"],
            }]);
            expect(String(historyRows[0]?.["error"])).toContain("The mailer 'local' could not hand a mail to its mail server");
        }, WORKER_CASE_TIMEOUT_MS);

        liveTest("a mail whose class declares no attempts, queued by a call that asks for two, goes on the job that retries and is tried twice against a closed port before it is reported failed once", async () =>
        {
            await QueueLiveApp.waitUntilClearOfTheHourTurn();

            const { app, mail } = await bootWith(await LocalSmtpServer.closedPortMailerConfig(), "voltis-live-mail-call-attempts");
            const ProbeMail = await MailLiveApp.mailClass(app.composedRoot, "ProbeMail");

            await mail.to("ada@example.test").queue(ProbeMail, { note: "two attempts" }, { maxAttempts: 2 });

            const worker = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=2"]);

            expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            expect(await failedMailRows()).toEqual([
                expect.objectContaining({ job: DELIVER_WITH_RETRIES_JOB_KEY, failure_kind: "failed", error_class: "MailTransportError", attempts: 2 }),
            ]);
            expect(await waitingMailRows()).toEqual([]);
            expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([
                expect.objectContaining({ event: "failed", reason: "transport", pid: worker.pid, mailClass: "ProbeMail" }),
            ]);
        }, WORKER_CASE_TIMEOUT_MS);
    });

    describe("a refusal, as a worker meets it", () =>
    {
        // Regression: a temporary refusal failed the mail at once, so a mail
        // sent through a server that greylists was never delivered.
        liveTest("a mail with three attempts that the server refuses once with 451, as a greylisting server does, is sent on its second attempt, which its row in the mail history counts", async () =>
        {
            await QueueLiveApp.waitUntilClearOfTheHourTurn();

            const server = await LocalSmtpServer.start();
            const { app, mail } = await bootWith(server.mailerConfig(), "voltis-live-mail-greylisted", { keepsHistory: true });
            const RetryingProbeMail = await MailLiveApp.mailClass(app.composedRoot, "RetryingProbeMail");

            server.refuseRecipient("ada@example.test", { responseCode: 451, times: 1 });
            await mail.to("ada@example.test").queue(RetryingProbeMail, { note: "greylisted" });

            const worker = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=2"]);

            expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            expect((await server.waitForMails(1)).map((received) => received.parsed.subject)).toEqual(["retrying probe greylisted"]);
            expect(await settledAttempts()).toEqual({ failed: [], finished: [2] });
            expect(MailLiveApp.outcomesIn(app.outcomesFile).map((outcome) => outcome.event)).toEqual(["sent"]);
            expect((await MailLiveApp.historyRowsOf(harness)).map((row) => [row["status"], row["attempts"]])).toEqual([["sent", 2]]);
        }, WORKER_CASE_TIMEOUT_MS);

        liveTest("a mail with three attempts that the server refuses with 550 fails on its first attempt and is not tried again, and its one failed row in the mail history names the sender the call gave and the server's reply code", async () =>
        {
            await QueueLiveApp.waitUntilClearOfTheHourTurn();

            const server = await LocalSmtpServer.start();
            const { app, mail } = await bootWith(server.mailerConfig(), "voltis-live-mail-refused", { keepsHistory: true });
            const RetryingProbeMail = await MailLiveApp.mailClass(app.composedRoot, "RetryingProbeMail");

            server.refuseRecipient("missing@example.test");
            await mail
                .to("missing@example.test")
                .from({ address: "billing@example.test", name: "Billing Team" })
                .queue(RetryingProbeMail, { note: "refused" });

            const worker = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=1"]);

            expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            expect(server.mails).toEqual([]);
            expect(await settledAttempts()).toEqual({ failed: [1], finished: [] });
            expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([
                expect.objectContaining({ event: "failed", reason: "rejected", pid: worker.pid }),
            ]);
            expect(QueueLiveApp.logLinesOf(worker).some((line) => line.message.includes("will not be retried, because the mail server refused the mail permanently"))).toBe(true);

            const failedEvent = MailLiveApp.onlyOutcomeIn(app.outcomesFile);
            const historyRows = await MailLiveApp.historyRowsOf(harness);

            expect(historyRows).toEqual([{
                message_id: failedEvent.messageId,
                mailer: "local",
                status: "failed",
                mail_class: "RetryingProbeMail",
                subject: null,
                sender: "Billing Team <billing@example.test>",
                recipients: { to: [{ address: "missing@example.test", name: null }], cc: [], bcc: [] },
                attempts: 1,
                error: failedEvent["errorMessage"],
            }]);
            expect(String(historyRows[0]?.["error"])).toContain("The mail server of the mailer 'local' refused a mail (550)");
        }, WORKER_CASE_TIMEOUT_MS);
    });

    describe("a file the worker attaches", () =>
    {
        liveTest("an attachment named by its path is read from the worker's disk when the worker builds the mail, and reaches the server byte for byte", async () =>
        {
            await QueueLiveApp.waitUntilClearOfTheHourTurn();

            const server = await LocalSmtpServer.start();
            const { app, mail } = await bootWith(server.mailerConfig(), "voltis-live-mail-attachment");
            const AttachingProbeMail = await MailLiveApp.mailClass(app.composedRoot, "AttachingProbeMail");
            const attachmentPath = joinPath(app.composedRoot, "storage", "attached-by-the-worker.bin");

            await mail.to("ada@example.test").queue(AttachingProbeMail, { note: "with a file", attachmentPath: attachmentPath });
            // Written only once the mail is queued: queue() stores the path,
            // and the file is read by whichever process builds the mail.
            await Bun.write(attachmentPath, ATTACHMENT_BYTES);

            const worker = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=1"]);

            expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });

            const [received] = await server.waitForMails(1);
            const attachments = received?.parsed.attachments ?? [];

            expect(received?.parsed.subject).toBe("attaching probe with a file");
            expect(attachments.map((attachment) => ({
                filename: attachment.filename,
                contentType: attachment.contentType,
                bytes: [...attachment.content],
            }))).toEqual([{ filename: "attached.txt", contentType: "text/plain", bytes: [...ATTACHMENT_BYTES] }]);
            expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([
                expect.objectContaining({ event: "sent", pid: worker.pid, mailClass: "AttachingProbeMail" }),
            ]);
        }, WORKER_CASE_TIMEOUT_MS);
    });

    describe("a send that does not finish", () =>
    {
        // A mail of one attempt must never be sent twice. The mail server
        // may have taken a mail whose worker was lost while sending it, so
        // the worker that reclaims the job fails it unsent, and reports
        // that the mail may have arrived.
        liveTest("a worker killed while it was sending leaves the mail's outcome unknown, which the worker that reclaims the job after its lease records, in the mail history too, without sending the mail again", async () =>
        {
            await QueueLiveApp.waitUntilClearOfTheHourTurn();

            const server = await LocalSmtpServer.start();
            const { app, mail } = await bootWith(server.mailerConfig(), "voltis-live-mail-worker-lost", { keepsHistory: true });
            const ProbeMail = await MailLiveApp.mailClass(app.composedRoot, "ProbeMail");

            server.leaveNextMessageUnanswered();
            await mail.to("ada@example.test").queue(ProbeMail, { note: "worker lost" });

            const lostWorker = await QueueLiveApp.startWorker(app.composedRoot);

            await server.waitForMessagesAwaitingAnswer(1, OUTCOME_WAIT_MS);
            expect(server.connectionsAccepted).toBe(1);
            expect(await waitingMailRows()).toEqual([
                expect.objectContaining({ note: "worker lost", reserved_by: QueueLiveApp.workerIdOf(lostWorker), has_started: true, attempts: 1 }),
            ]);
            // The mail is with the server, unanswered, and the history holds nothing yet.
            expect(await MailLiveApp.historyRowsOf(harness)).toEqual([]);

            lostWorker.signal("SIGKILL");
            expect(await lostWorker.waitForExit()).toEqual({ exitCode: null, signalCode: "SIGKILL" });

            const reclaimingWorker = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=1"]);

            expect(await reclaimingWorker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            // The queue counts each reservation of the job as an attempt,
            // the reclaiming worker's included, so a mail of one attempt is
            // recorded with two, though it was started only once.
            expect(await failedMailRows()).toEqual([
                expect.objectContaining({ job: DELIVER_ONCE_JOB_KEY, failure_kind: "outcome-unknown", error_class: "JobWorkerLostError", attempts: 2 }),
            ]);
            expect(await waitingMailRows()).toEqual([]);

            const outcomes = MailLiveApp.outcomesIn(app.outcomesFile);

            expect(outcomes).toEqual([
                expect.objectContaining({ event: "failed", reason: "outcome-unknown", pid: reclaimingWorker.pid, mailClass: "ProbeMail", subject: null }),
            ]);
            expect(String(outcomes[0]?.["errorMessage"])).toContain("It runs once, so it does not run again.");
            // The reclaiming worker never connected: the one connection the
            // server took was the lost worker's.
            expect(server.connectionsAccepted).toBe(1);
            expect(server.messagesAwaitingAnswer).toBe(1);
            expect(server.mails).toEqual([]);

            // The history's row says one attempt, the one the lost worker
            // started, where the failed jobs table counts two reservations.
            const historyRows = await MailLiveApp.historyRowsOf(harness);

            expect(historyRows).toEqual([{
                message_id: outcomes[0]?.messageId,
                mailer: "local",
                status: "outcome-unknown",
                mail_class: "ProbeMail",
                subject: null,
                sender: null,
                recipients: { to: [{ address: "ada@example.test", name: null }], cc: [], bcc: [] },
                attempts: 1,
                error: outcomes[0]?.["errorMessage"],
            }]);
            expect(String(historyRows[0]?.["error"])).toContain(
                "The worker running job 'DeliverQueuedMailOnceJob' was lost or stopped after the job started, so the job may have done its work."
            );
        }, WORKER_CASE_TIMEOUT_MS);

        liveTest("a send that runs past the mail class's two-second timeout is stopped by the attempt's abort signal, which closes the connection, and is recorded as outcome-unknown, since the server already had the mail, while the same worker goes on to send the next mail", async () =>
        {
            await QueueLiveApp.waitUntilClearOfTheHourTurn();

            const server = await LocalSmtpServer.start();
            const { app, mail } = await bootWith(server.mailerConfig(), "voltis-live-mail-timed-out", { keepsHistory: true });
            const TimingOutProbeMail = await MailLiveApp.mailClass(app.composedRoot, "TimingOutProbeMail");
            const ProbeMail = await MailLiveApp.mailClass(app.composedRoot, "ProbeMail");

            server.leaveNextMessageUnanswered();
            await mail.to("ada@example.test").queue(TimingOutProbeMail, { note: "past its timeout" });

            const worker = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=2"]);
            const [timedOut] = await MailLiveApp.waitForOutcomes(app.outcomesFile, 1, OUTCOME_WAIT_MS);
            const timedOutMessage = "Whether the mail was sent is not known: the attempt sending it passed its timeout of " +
                "2000ms before it finished, and the mail server may already have taken the mail.";

            expect(timedOut).toEqual(expect.objectContaining({
                event: "failed",
                reason: "outcome-unknown",
                pid: worker.pid,
                mailClass: "TimingOutProbeMail",
                subject: null,
                errorMessage: timedOutMessage,
            }));
            // The send had reached the server and was waiting on its reply.
            expect(server.messagesAwaitingAnswer).toBe(1);
            expect((await MailLiveApp.historyRowsOf(harness)).map((row) => [row["status"], row["mail_class"], row["error"]])).toEqual([
                ["outcome-unknown", "TimingOutProbeMail", timedOutMessage],
            ]);
            // The mailer's idle timeout is thirty seconds, so only the
            // attempt's abort signal closes the connection this soon.
            await server.waitForOpenConnections(0, 5_000);
            expect(RunningProcesses.isRunning(worker.pid)).toBe(true);

            // The worker reports the failure before it moves the job to the
            // failed jobs table, so the row is waited for.
            const failedRows = await waitForValue(
                failedMailRows,
                (rows) => rows.length > 0,
                "the worker moves the timed-out mail to the failed jobs table",
                OUTCOME_WAIT_MS
            );

            expect(failedRows).toEqual([
                expect.objectContaining({ job: DELIVER_ONCE_JOB_KEY, failure_kind: "failed", error_class: "JobTimedOutError", attempts: 1 }),
            ]);

            await mail.to("ada@example.test").queue(ProbeMail, { note: "after the timeout" });

            expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            expect((await server.waitForMails(1)).map((received) => received.parsed.subject)).toEqual(["probe after the timeout"]);
            expect(MailLiveApp.outcomesIn(app.outcomesFile).map((outcome) => [outcome.event, outcome.pid])).toEqual([
                ["failed", worker.pid],
                ["sent", worker.pid],
            ]);
        }, WORKER_CASE_TIMEOUT_MS);
    });

    describe("a failed mail put back, and a worker for another queue", () =>
    {
        // A mail of one attempt is a runOnce job, which queue:retry leaves
        // where it is unless it is given --force.
        liveTest("a mail of one attempt that failed is left by queue:retry, and put back by queue:retry --force, after which a worker sends it with the message id it was queued with", async () =>
        {
            await QueueLiveApp.waitUntilClearOfTheHourTurn();

            const server = await LocalSmtpServer.start();
            const { app, mail } = await bootWith(server.mailerConfig(), "voltis-live-mail-retry-forced");
            const ProbeMail = await MailLiveApp.mailClass(app.composedRoot, "ProbeMail");

            server.refuseNextConnection();
            await mail.to("ada@example.test").queue(ProbeMail, { note: "sent on retry" });

            const failingWorker = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=1"]);

            expect(await failingWorker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });

            const [failedRow] = await failedMailRows();
            const failedJobId = String(failedRow?.["id"]);

            expect(failedRow).toEqual(expect.objectContaining({ job: DELIVER_ONCE_JOB_KEY, error_class: "MailTransportError", attempts: 1 }));

            const leftAlone = await SubprocessApp.runToExit(app.composedRoot, { arguments: ["queue:retry", failedJobId, "--connection=database"] });

            leftAlone.expectExitCode(1);
            expect(leftAlone.terminalText).toContain("Left 1 runOnce job(s) where they are");
            expect((await failedMailRows()).map((row) => row["id"])).toEqual([failedJobId]);

            const forced = await SubprocessApp.runToExit(app.composedRoot, { arguments: ["queue:retry", failedJobId, "--connection=database", "--force"] });

            forced.expectExitCode(0);
            expect(forced.terminalText).toContain("Put 1 failed job(s) back on their queues on 'database'.");
            expect(await failedMailRows()).toEqual([]);

            const retryingWorker = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=1"]);

            expect(await retryingWorker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            expect((await server.waitForMails(1)).map((received) => received.parsed.subject)).toEqual(["probe sent on retry"]);

            const outcomes = MailLiveApp.outcomesIn(app.outcomesFile);

            expect(outcomes).toEqual([
                expect.objectContaining({ event: "failed", reason: "transport", pid: failingWorker.pid }),
                expect.objectContaining({ event: "sent", pid: retryingWorker.pid }),
            ]);
            expect(outcomes[1]?.messageId).toBe(outcomes[0]?.messageId ?? "");
            expect(await waitingMailRows()).toEqual([]);
        }, WORKER_CASE_TIMEOUT_MS);

        liveTest("a worker started with --queue for another queue sends the mail on that queue and leaves the mail on the application's default queue in the jobs table, untouched", async () =>
        {
            await QueueLiveApp.waitUntilClearOfTheHourTurn();

            const server = await LocalSmtpServer.start();
            const { app, mail } = await bootWith(server.mailerConfig(), "voltis-live-mail-other-queue");
            const ProbeMail = await MailLiveApp.mailClass(app.composedRoot, "ProbeMail");

            await mail.to("ada@example.test").queue(ProbeMail, { note: "on the default queue" });
            // A moment apart, so the mail on the default queue is the older
            // one, which a worker serving every queue would take first.
            await Bun.sleep(5);
            await mail.to("ada@example.test").queue(ProbeMail, { note: "on the reports queue" }, { queue: "reports" });

            const worker = await QueueLiveApp.startWorker(app.composedRoot, ["--queue=reports", "--max-jobs=1"]);

            expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
            expect(server.mails.map((received) => received.parsed.subject)).toEqual(["probe on the reports queue"]);
            expect(await waitingMailRows()).toEqual([
                { note: "on the default queue", queue: "default", attempts: 0, reserved_by: null, has_started: false },
            ]);
            expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([
                expect.objectContaining({ event: "sent", pid: worker.pid, subject: "probe on the reports queue" }),
            ]);
        }, WORKER_CASE_TIMEOUT_MS);
    });
});
