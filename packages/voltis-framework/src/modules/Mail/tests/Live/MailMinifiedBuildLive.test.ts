import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { MailLiveApp } from "@voltis/modules/Testing/Internal/Mail/MailLiveApp";
import type { BootedMailLiveApp } from "@voltis/modules/Testing/Internal/Mail/MailLiveApp";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import type { SubprocessRun } from "@voltis/modules/Testing/Internal/Process/SubprocessRun";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";

/**
 * Queued mail from the mail live fixture built with `voltis build
 * --minify`, as a deploy builds an app, and sent by a real `queue:work`
 * process run from the bundle, as a deploy runs one, on real Postgres.
 * The mail is queued from this process, booted from the same root's
 * source, so the bundle's worker has to find the mail class and the
 * delivery job by the keys the source wrote, with the bundle's class
 * names mangled. One case queues a job of the app's own instead, which
 * the bundle's worker builds with the `MailManager` it injects and which
 * sends a mail itself. Each case reads what came of its mail from the
 * failed jobs table and from the mail events the bundle's worker wrote
 * to the outcomes file.
 *
 * Runs only under the open gate (`bun run test:mail:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "mail_minified_build" });

/** How long `voltis build --minify` may take to exit. */
const BUILD_EXIT_TIMEOUT_MS: number = 30_000;

/**
 * How long a worker run from the bundle may take to exit. Each is also
 * started with `--max-seconds`, below this, so a worker that is never
 * handed the jobs it waits for exits on its own and its rows are read.
 */
const BUNDLE_WORKER_EXIT_TIMEOUT_MS: number = 30_000;

/** The `--max-seconds` each worker run from the bundle is started with. */
const BUNDLE_WORKER_MAX_SECONDS: number = 15;

/**
 * The time a case may take: the wait for the turn of the hour, the build
 * and the worker at their bounds, and room for the app's boot in this
 * process and the case's own reads.
 */
const CASE_TIMEOUT_MS: number = QueueLiveApp.LONGEST_HOUR_TURN_WAIT_MS + BUILD_EXIT_TIMEOUT_MS + BUNDLE_WORKER_EXIT_TIMEOUT_MS + 15_000;

/**
 * Boots the mail live app in this process from its source, with two
 * mailers, `local` on `server` (the default) and `closed` on a port
 * nothing listens on, and the queue's tables installed, then builds it
 * with `voltis build --minify`. Both mailers' addresses are written into
 * its config before the build, so the bundle holds them.
 */
async function bootAndBuildMinified(server: LocalSmtpServer, applicationName: string): Promise<BootedMailLiveApp>
{
    const booted = await MailLiveApp.boot(harness, {
        applicationName: applicationName,
        mailers: {
            local: server.mailerConfig(),
            closed: await LocalSmtpServer.closedPortMailerConfig(),
        },
    });

    await LiveApp.buildMinified(booted.app.composedRoot, BUILD_EXIT_TIMEOUT_MS);

    return booted;
}

/**
 * Runs `queue:work --connection=database` from the bundle, as `bun
 * dist/main.compiled.js` with the app's root as its working directory,
 * with `workerArguments` after it and its logs on the console, and waits
 * for it to exit.
 */
async function runBundleWorkerToExit(composedRoot: string, workerArguments: readonly string[]): Promise<SubprocessRun>
{
    return await SubprocessApp.runToExit(composedRoot, {
        entry: LiveApp.BUNDLE_ENTRY,
        arguments: ["queue:work", "--connection=database", `--max-seconds=${BUNDLE_WORKER_MAX_SECONDS}`, ...workerArguments],
        env: QueueLiveApp.CONSOLE_LOGGING,
        exitTimeoutMs: BUNDLE_WORKER_EXIT_TIMEOUT_MS,
    });
}

/** The failed jobs of the application's own queues, with what each failed with, oldest first. */
async function failedApplicationJobs(): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    return await QueueLiveApp.applicationRowsOf(harness, "failed_jobs", {
        columns: ["kind", "queue", "job", "attempts", "max_attempts", "error_class", "error_message"],
        orderBy: "failed_at, id",
    });
}

/** The jobs of the application's own queues still waiting or reserved, oldest first. */
async function waitingApplicationJobs(): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    return await QueueLiveApp.applicationRowsOf(harness, "jobs", { columns: ["job", "attempts"], orderBy: "created_at, id" });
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

    await harness.resetFileSchemas();
});

afterAll(async () =>
{
    await harness.stop();
});

describe("queued mail sent by a worker run from the minified bundle", () =>
{
    // Registered first, so every worker serving from a composed root is
    // killed before LiveApp's teardown removes the root.
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    liveTest("a mail the bundle's worker sends reaches the server, its class found again by the key this process queued it under", async () =>
    {
        await QueueLiveApp.waitUntilClearOfTheHourTurn();

        const server = await LocalSmtpServer.start();
        const { app, mail } = await bootAndBuildMinified(server, "voltis-live-mail-bundle-sent");
        const ProbeMail = await MailLiveApp.mailClass(app.composedRoot, "ProbeMail");

        await mail.to("ada@example.test").queue(ProbeMail, { note: "from the bundle" });

        const worker = await runBundleWorkerToExit(app.composedRoot, ["--max-jobs=1"]);

        worker.expectExitCode(0);
        expect((await server.waitForMails(1)).map((received) => received.parsed.subject)).toEqual(["probe from the bundle"]);
        expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([
            expect.objectContaining({ event: "sent", pid: worker.pid, mailClass: "ProbeMail" }),
        ]);
        expect(await failedApplicationJobs()).toEqual([]);
        expect(await waitingApplicationJobs()).toEqual([]);
    }, CASE_TIMEOUT_MS);

    liveTest("a job of the application's own, run by the bundle's worker, is built with the MailManager its constructor names by type, and the mail it sends, of a class with no displayName, is named in its event by its source name", async () =>
    {
        await QueueLiveApp.waitUntilClearOfTheHourTurn();

        const server = await LocalSmtpServer.start();
        const { app, queues } = await bootAndBuildMinified(server, "voltis-live-mail-bundle-injected");

        await queues.push(await MailLiveApp.jobClass(app.composedRoot, "SendPlainProbeMailJob"), { note: "injected" }, { connection: "database" });

        const worker = await runBundleWorkerToExit(app.composedRoot, ["--max-jobs=1"]);

        worker.expectExitCode(0);
        expect(await failedApplicationJobs()).toEqual([]);
        expect((await server.waitForMails(1)).map((received) => received.parsed.subject)).toEqual(["plain probe injected"]);
        expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([
            expect.objectContaining({ event: "sent", pid: worker.pid, mailClass: "PlainProbeMail" }),
        ]);
    }, CASE_TIMEOUT_MS);

    liveTest("a mail with the one attempt a queued mail gets by default, to a closed port, fails on that attempt, and the failed jobs table names the transport error by its readable class name", async () =>
    {
        await QueueLiveApp.waitUntilClearOfTheHourTurn();

        const server = await LocalSmtpServer.start();
        const { app, mail } = await bootAndBuildMinified(server, "voltis-live-mail-bundle-closed");
        const ProbeMail = await MailLiveApp.mailClass(app.composedRoot, "ProbeMail");

        await mail.mailer("closed").to("ada@example.test").queue(ProbeMail, { note: "one attempt" });

        const worker = await runBundleWorkerToExit(app.composedRoot, ["--max-jobs=1"]);

        worker.expectExitCode(0);

        const failedJobs = await failedApplicationJobs();

        expect(failedJobs).toEqual([expect.objectContaining({
            kind: "framework",
            queue: "default",
            job: "voltis#DeliverQueuedMailOnceJob",
            attempts: 1,
            max_attempts: 1,
            error_class: "MailTransportError",
        })]);
        expect(String(failedJobs[0]?.["error_message"])).toContain("The mailer 'closed' could not hand a mail to its mail server");
        expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([
            expect.objectContaining({ event: "failed", reason: "transport", pid: worker.pid, mailClass: "ProbeMail" }),
        ]);
        expect(await waitingApplicationJobs()).toEqual([]);
    }, CASE_TIMEOUT_MS);

    liveTest("a mail with three attempts, to a closed port, is tried three times before it fails, and the bundle's worker writes one failed event for it", async () =>
    {
        await QueueLiveApp.waitUntilClearOfTheHourTurn();

        const server = await LocalSmtpServer.start();
        const { app, mail } = await bootAndBuildMinified(server, "voltis-live-mail-bundle-attempts");
        const RetryingProbeMail = await MailLiveApp.mailClass(app.composedRoot, "RetryingProbeMail");

        await mail.mailer("closed").to("ada@example.test").queue(RetryingProbeMail, { note: "three attempts" });

        const worker = await runBundleWorkerToExit(app.composedRoot, ["--max-jobs=3"]);

        worker.expectExitCode(0);
        expect(await failedApplicationJobs()).toEqual([expect.objectContaining({
            kind: "framework",
            queue: "default",
            job: "voltis#DeliverQueuedMailJob",
            attempts: 3,
            max_attempts: 3,
            error_class: "MailTransportError",
        })]);
        expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([
            expect.objectContaining({ event: "failed", reason: "transport", pid: worker.pid, mailClass: "RetryingProbeMail" }),
        ]);
        expect(await waitingApplicationJobs()).toEqual([]);
    }, CASE_TIMEOUT_MS);

    liveTest("a mail with three attempts the server refused permanently fails on its first attempt and is not tried again, the worker's log naming the delivery job by its readable name", async () =>
    {
        await QueueLiveApp.waitUntilClearOfTheHourTurn();

        const server = await LocalSmtpServer.start();
        const { app, mail } = await bootAndBuildMinified(server, "voltis-live-mail-bundle-refused");
        const RetryingProbeMail = await MailLiveApp.mailClass(app.composedRoot, "RetryingProbeMail");

        server.refuseRecipient("missing@example.test");
        await mail.to("missing@example.test").queue(RetryingProbeMail, { note: "refused" });

        const worker = await runBundleWorkerToExit(app.composedRoot, ["--max-jobs=1"]);

        worker.expectExitCode(0);
        expect(server.mails).toEqual([]);
        expect(await failedApplicationJobs()).toEqual([expect.objectContaining({
            kind: "framework",
            queue: "default",
            job: "voltis#DeliverQueuedMailJob",
            attempts: 1,
            max_attempts: 3,
            error_class: "MailRejectedError",
        })]);
        expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([
            expect.objectContaining({ event: "failed", reason: "rejected", pid: worker.pid, mailClass: "RetryingProbeMail" }),
        ]);
        expect(QueueLiveApp.logLinesOf(worker).some((line) => line.message.includes(
            "Job 'DeliverQueuedMailJob' failed on attempt 1 of 3, and will not be retried, because the mail server refused the mail permanently"
        ))).toBe(true);
        expect(await waitingApplicationJobs()).toEqual([]);
    }, CASE_TIMEOUT_MS);
});
