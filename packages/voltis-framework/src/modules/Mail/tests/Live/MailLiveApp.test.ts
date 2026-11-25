import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";

import { Duration } from "@voltis/modules/DateTime/Duration";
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
 * The mail live fixture end to end, as every later mail live suite uses
 * it: composed over the harness's database with a mailer on a local mail
 * server, booted in-process to send and queue mail, and served by a real
 * `queue:work` process for the queued mail, every mail event written to
 * the outcomes file by whichever process dispatched it. If a link fails
 * here, no mail live suite can run.
 *
 * Runs only under the open gate (`bun run test:mail:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "mail_live_app" });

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
        const app = await MailLiveApp.compose(harness, { applicationName: "voltis-live-mail-app-send", mailers: { local: server.mailerConfig() } });
        const application = await LiveApp.boot(app.composedRoot);
        const mail = await application.container.resolve(MailManager);
        const ProbeMail = await MailLiveApp.mailClass(app.composedRoot, "ProbeMail");

        const sent = await mail.to("ada@example.test").send(ProbeMail, { note: "in-process" });
        const [received] = await server.waitForMails(1);

        expect(received?.parsed.subject).toBe("probe in-process");
        expect(received?.envelopeSender).toBe("hello@example.test");
        expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([expect.objectContaining({
            event: "sent",
            pid: process.pid,
            messageId: sent.messageId,
            mailer: "local",
            mailClass: "ProbeMail",
            to: ["ada@example.test"],
        })]);
    });

    liveTest("a mail queued in-process on the database connection is sent by a spawned worker, which writes its MailSentEvent", async () =>
    {
        const server = await LocalSmtpServer.start();
        const app = await MailLiveApp.compose(harness, { applicationName: "voltis-live-mail-app-queue", mailers: { local: server.mailerConfig() } });
        const application = await LiveApp.boot(app.composedRoot);
        const mail = await application.container.resolve(MailManager);
        const queues = await application.container.resolve(QueueManager);
        const ProbeMail = await MailLiveApp.mailClass(app.composedRoot, "ProbeMail");

        await (await queues.tableInstallerFor("database")).install();
        await mail.to("ada@example.test").queue(ProbeMail, { note: "queued" });

        expect(server.mails).toEqual([]);

        const worker = await QueueLiveApp.startWorker(app.composedRoot, ["--max-jobs=1"]);

        expect(await worker.waitForExit()).toEqual({ exitCode: 0, signalCode: null });
        expect((await server.waitForMails(1)).map((received) => received.parsed.subject)).toEqual(["probe queued"]);
        expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([
            expect.objectContaining({ event: "sent", pid: worker.pid, mailClass: "ProbeMail" }),
        ]);
    });

    liveTest("mailClass() loads a class from the composed root, and names a class the fixture does not have", async () =>
    {
        const app = await MailLiveApp.compose(harness, {
            applicationName: "voltis-live-mail-app-classes",
            mailers: { local: { driver: "smtp", host: LocalSmtpServer.HOST, port: 1 } },
        });

        expect((await MailLiveApp.mailClass(app.composedRoot, "RetryingProbeMail")).maxAttempts).toBe(3);
        await expect(MailLiveApp.mailClass(app.composedRoot, "MissingMail")).rejects.toThrow("has no mail class 'MissingMail'");
    });

    liveTest("compose() refuses a setting that is not plain data, naming where it is, since config/mail.ts is written as JSON", async () =>
    {
        await expect(MailLiveApp.compose(harness, {
            applicationName: "voltis-live-mail-app-refused",
            mailers: { local: { driver: "smtp", host: LocalSmtpServer.HOST, port: 1, connectTimeout: Duration.ofSeconds(1) } },
        })).rejects.toThrow("'mail.mailers.local.connectTimeout' cannot hold a value that is not plain data");
    });

    liveTest("outcomesIn() reads every complete line and leaves a line still being written for a later read", async () =>
    {
        const app = await MailLiveApp.compose(harness, {
            applicationName: "voltis-live-mail-app-lines",
            mailers: { local: { driver: "smtp", host: LocalSmtpServer.HOST, port: 1 } },
        });

        appendFileSync(app.outcomesFile, `${JSON.stringify({ pid: 1, event: "sent", messageId: "<a@example.test>" })}\n{"pid": 2, "ev`);

        expect(MailLiveApp.outcomesIn(app.outcomesFile)).toEqual([{ pid: 1, event: "sent", messageId: "<a@example.test>" }]);
    });
});
