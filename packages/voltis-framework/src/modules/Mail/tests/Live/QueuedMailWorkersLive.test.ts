import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { MailManager } from "@voltis/modules/Mail/MailManager";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { MailLiveApp } from "@voltis/modules/Testing/Internal/Mail/MailLiveApp";
import type { ComposedMailLiveApp } from "@voltis/modules/Testing/Internal/Mail/MailLiveApp";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";

/**
 * Queued mail as real `queue:work` processes send it, on real Postgres,
 * to a mail server on the machine: how a worker treats a mail the server
 * refused, permanently or temporarily.
 *
 * Runs only under the open gate (`bun run test:mail:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "mail_queued_workers" });

/** The mail live app over `server`, booted in this process with the queue's tables installed, and its mail manager. */
async function bootOver(server: LocalSmtpServer, applicationName: string): Promise<{ readonly app: ComposedMailLiveApp; readonly mail: MailManager }>
{
    const app = await MailLiveApp.compose(harness, { applicationName: applicationName, mailers: { local: server.mailerConfig() } });
    const application = await LiveApp.boot(app.composedRoot);
    const queues = await application.container.resolve(QueueManager);

    await (await queues.tableInstallerFor("database")).install();
    await harness.adminExecuteRaw(`truncate "${harness.schemaName}".jobs, "${harness.schemaName}".failed_jobs, "${harness.schemaName}".finished_jobs`);

    return { app: app, mail: await application.container.resolve(MailManager) };
}

/** The attempts of each failed and finished job of the application's own queues, by table. */
async function settledAttempts(): Promise<{ readonly failed: readonly unknown[]; readonly finished: readonly unknown[] }>
{
    const attemptsIn = async (tableName: string): Promise<readonly unknown[]> =>
    {
        const rows = (await harness.adminExecute(`select attempts from "${harness.schemaName}".${tableName} where queue <> 'voltis'`)).rows;

        return rows.map((row) => row["attempts"]);
    };

    return { failed: await attemptsIn("failed_jobs"), finished: await attemptsIn("finished_jobs") };
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
});

afterAll(async () =>
{
    await harness.stop();
});

describe("Queued mail — a refusal, as a worker meets it", () =>
{
    // Registered first, so a worker serving from a composed root is killed
    // before LiveApp's teardown removes the root.
    SubprocessApp.installTeardown();
    LiveApp.installTeardown();
    LocalSmtpServer.installTeardown();

    // Regression: a temporary refusal failed the mail at once, so a mail
    // sent through a server that greylists was never delivered.
    liveTest("a mail with three attempts that the server refuses once with 451, as a greylisting server does, is sent on its second attempt", async () =>
    {
        const server = await LocalSmtpServer.start();
        const { app, mail } = await bootOver(server, "voltis-live-mail-greylisted");
        const RetryingProbeMail = await MailLiveApp.mailClass(app.composedRoot, "RetryingProbeMail");

        server.refuseRecipient("ada@example.test", { responseCode: 451, times: 1 });
        await mail.to("ada@example.test").queue(RetryingProbeMail, { note: "greylisted" });

        const worker = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=2"]);

        expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
        expect((await server.waitForMails(1)).map((received) => received.parsed.subject)).toEqual(["retrying probe greylisted"]);
        expect(await settledAttempts()).toEqual({ failed: [], finished: [2] });
        expect(MailLiveApp.outcomesIn(app.outcomesFile).map((outcome) => outcome.event)).toEqual(["sent"]);
    });

    liveTest("a mail with three attempts that the server refuses with 550 fails on its first attempt and is not tried again", async () =>
    {
        const server = await LocalSmtpServer.start();
        const { app, mail } = await bootOver(server, "voltis-live-mail-refused");
        const RetryingProbeMail = await MailLiveApp.mailClass(app.composedRoot, "RetryingProbeMail");

        server.refuseRecipient("missing@example.test");
        await mail.to("missing@example.test").queue(RetryingProbeMail, { note: "refused" });

        const worker = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=1"]);

        expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
        expect(server.mails).toEqual([]);
        expect(await settledAttempts()).toEqual({ failed: [1], finished: [] });
        expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([
            expect.objectContaining({ event: "failed", reason: "rejected", pid: worker.pid }),
        ]);
        expect(QueueLiveApp.logLinesOf(worker).some((line) => line.message.includes("will not be retried, because the mail server refused the mail permanently"))).toBe(true);
    });
});
