import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { MailEncryption } from "@voltis/modules/Mail/Enums/MailEncryption";
import { MailRejectedError } from "@voltis/modules/Mail/Errors/MailRejectedError";
import { MailTransportError } from "@voltis/modules/Mail/Errors/MailTransportError";
import type { DriverReceipt } from "@voltis/modules/Mail/Types/DriverReceipt";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { TestCertificate } from "@voltis/modules/Testing/Internal/Mail/TestCertificate";
import { TestOutgoingMails } from "@voltis/modules/Testing/Internal/Mail/TestOutgoingMails";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import type { SubprocessExit } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";

/**
 * The SMTP driver with `pool` on, against a mail server on the machine:
 * mails sent one after another share one connection, which stays open;
 * `close()` ends the idle connections, lets a send already under way
 * finish, and fails a send still waiting for a free connection; and a
 * process that sent pooled mail exits on its own once it has closed its
 * driver, or, when it never does, only once its connection has been idle
 * for the mailer's `idleTimeout`. For contrast, with `pool` off each mail
 * opens and closes a connection of its own, so a process that sent
 * unpooled mail exits without closing its driver.
 *
 * Runs only under the open gate (`bun run test:mail:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);

/** The most connections the SMTP library's pool opens to one server, its own default, which the module does not change. */
const POOLED_CONNECTION_LIMIT: number = 5;

/** How long a spawned process is given to send its three mails before the case fails, naming what the process wrote. */
const PROCESS_MAIL_WAIT_MS: number = 6_000;

/** How long a spawned process is given to exit once its mails have arrived before the case fails, naming what the process wrote. */
const PROCESS_EXIT_WAIT_MS: number = 6_000;

/** Each spawned-process case's own time limit: above every wait inside it, so a wait that expires fails the case with what the process wrote. */
const PROCESS_CASE_TIMEOUT_MS: number = 20_000;

const MODULES_PATH: string = fileURLToPath(new URL("../../../", import.meta.url));

const SENDING_SCRIPT_NAME: string = "send-three-mails.ts";

/**
 * The script a spawned process runs: it builds the SMTP driver for the
 * mailer config it is given, with the idle timeout it is given, sends
 * three mails one after another, and closes the driver only when told to.
 * It then does nothing more, so the process ends only when nothing is left
 * open.
 */
const SENDING_SCRIPT: string = [
    "const [modulesPath, mailerConfigJson, idleTimeoutMsText, closesDriverText] = Bun.argv.slice(2);",
    "const { LocalSmtpServer } = await import(modulesPath + \"/Testing/Internal/Mail/LocalSmtpServer.ts\");",
    "const { Duration } = await import(modulesPath + \"/DateTime/Duration.ts\");",
    "const { TestOutgoingMails } = await import(modulesPath + \"/Testing/Internal/Mail/TestOutgoingMails.ts\");",
    "const mailerConfig = { ...JSON.parse(mailerConfigJson), idleTimeout: Duration.ofMilliseconds(Number(idleTimeoutMsText)) };",
    "const driver = LocalSmtpServer.smtpDriverFor(mailerConfig);",
    "for (let mailNumber = 1; mailNumber <= 3; mailNumber += 1)",
    "{",
    "    await driver.send(TestOutgoingMails.of({ subject: \"pooled mail \" + mailNumber }));",
    "}",
    "if (closesDriverText === \"closes-driver\")",
    "{",
    "    await driver.close();",
    "}",
    "console.log(\"sent three mails\");",
    "",
].join("\n");

let certificate: TestCertificate;

let scriptFolder: string | null = null;

/** What became of a spawned process that sent mail and exited. */
type SendingProcessOutcome = {
    /** How long after the server received the third mail the process had exited and its output been read. */
    readonly exitedAfterMs: number;

    readonly exit: SubprocessExit;
    readonly standardOutput: string;
    readonly standardError: string;
};

/** Whether `work` is still pending after the event loop has had `settleMs` to run. */
async function isStillPending(work: Promise<unknown>, settleMs: number): Promise<boolean>
{
    const pendingMarker = Symbol("pending");

    return await Promise.race([work.then(() => "settled", () => "settled"), Bun.sleep(settleMs).then(() => pendingMarker)]) === pendingMarker;
}

/**
 * Runs the sending script in a new Bun process against `server`, through
 * `SubprocessApp`, which gives it only `PATH`, `HOME` and `TMPDIR` from
 * this process's environment, and waits a bounded time for the three
 * mails and then for the process to exit by itself. A wait that expires
 * fails naming the process's pid and everything it wrote, and the
 * teardown `SubprocessApp.installTeardown()` installs kills a process
 * still running. `whileRunning` is awaited once the server has received
 * the third mail, while the process may still be running.
 */
async function runSendingProcess(
    server: LocalSmtpServer,
    options: { readonly isPooled: boolean; readonly idleTimeoutMs: number; readonly closesDriver: boolean },
    whileRunning: (sendingProcess: SubprocessApp) => Promise<void> = async () => undefined
): Promise<SendingProcessOutcome>
{
    if (scriptFolder === null)
    {
        throw new Error("The sending script's folder was not made: the live gate is closed.");
    }

    const sendingProcess = await SubprocessApp.start(scriptFolder, {
        entry: SENDING_SCRIPT_NAME,
        arguments: [
            MODULES_PATH,
            JSON.stringify(server.mailerConfig({ pool: options.isPooled })),
            String(options.idleTimeoutMs),
            options.closesDriver ? "closes-driver" : "keeps-driver-open",
        ],
        readiness: { kind: "spawned" },
    });

    try
    {
        await server.waitForMails(3, PROCESS_MAIL_WAIT_MS);
    }
    catch (mailWaitError)
    {
        throw new Error(
            `${String(mailWaitError)}\nThe sending process (pid ${sendingProcess.pid}) wrote:\n` +
            `--- stdout ---\n${sendingProcess.standardOutput}\n--- stderr ---\n${sendingProcess.standardError}`,
            { cause: mailWaitError }
        );
    }

    const thirdMailReceivedAt = performance.now();

    await whileRunning(sendingProcess);

    const exit = await sendingProcess.waitForExit(PROCESS_EXIT_WAIT_MS);

    return {
        exitedAfterMs: performance.now() - thirdMailReceivedAt,
        exit: exit,
        standardOutput: sendingProcess.standardOutput,
        standardError: sendingProcess.standardError,
    };
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    certificate = await TestCertificate.create();
    scriptFolder = mkdtempSync(joinPath(tmpdir(), "voltis-mail-pooled-process-"));
    writeFileSync(joinPath(scriptFolder, SENDING_SCRIPT_NAME), SENDING_SCRIPT, "utf-8");
});

afterAll(() =>
{
    if (scriptFolder !== null)
    {
        rmSync(scriptFolder, { recursive: true, force: true });
        scriptFolder = null;
    }
});

describe("SmtpMailDriver with pooled connections — keeping connections open", () =>
{
    LocalSmtpServer.installTeardown();

    liveTest("with pool on, mails sent one after another go over one connection, which stays open after them, in plain text and over STARTTLS", async () =>
    {
        for (const encryption of [MailEncryption.None, MailEncryption.StartTls])
        {
            const server = await LocalSmtpServer.start({ encryption: encryption, certificate: certificate });
            const driver = server.smtpDriver({ pool: true });

            try
            {
                for (let mailNumber = 1; mailNumber <= 3; mailNumber += 1)
                {
                    await driver.send(TestOutgoingMails.of({ subject: `pooled mail ${mailNumber}` }));
                }

                expect([encryption, server.connectionsAccepted, server.openConnections]).toEqual([encryption, 1, 1]);
            }
            finally
            {
                await driver.close();
            }

            expect(server.mails.map((received) => [received.parsed.subject, received.isEncrypted])).toEqual([
                ["pooled mail 1", encryption !== MailEncryption.None],
                ["pooled mail 2", encryption !== MailEncryption.None],
                ["pooled mail 3", encryption !== MailEncryption.None],
            ]);
        }
    });

    liveTest("with pool off, each mail opens a connection of its own and closes it once the mail is sent", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = server.smtpDriver();

        try
        {
            for (let mailNumber = 1; mailNumber <= 3; mailNumber += 1)
            {
                await driver.send(TestOutgoingMails.of());
            }

            expect(server.connectionsAccepted).toBe(3);
            await server.waitForOpenConnections(0, 2_000);
        }
        finally
        {
            await driver.close();
        }
    });
});

describe("SmtpMailDriver with pooled connections — close()", () =>
{
    LocalSmtpServer.installTeardown();

    liveTest("close() ends every idle pooled connection, however many the sends opened", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = server.smtpDriver({ pool: true });
        const concurrentSends = [1, 2, 3].map(async () => await driver.send(TestOutgoingMails.of()));
        const sendOutcomes = await Promise.allSettled(concurrentSends);

        expect(sendOutcomes.map((outcome) => outcome.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
        expect([server.connectionsAccepted, server.openConnections]).toEqual([3, 3]);

        await driver.close();
        await server.waitForOpenConnections(0, 2_000);

        expect(server.mails).toHaveLength(3);
    });

    liveTest("a send under way when close() is called still finishes, and its connection is closed once it has", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = server.smtpDriver({ pool: true });

        server.delayNextMessageAnswer(500);

        const sending: Promise<DriverReceipt> = driver.send(TestOutgoingMails.of({ subject: "under way at close" }));

        await server.waitForMessagesAwaitingAnswer(1);
        await driver.close();

        expect(await sending).toEqual({ accepted: ["recipient@example.test"], rejected: [], providerMessageId: null });
        expect(server.mails.map((received) => received.parsed.subject)).toEqual(["under way at close"]);
        await server.waitForOpenConnections(0, 2_000);
    });

    liveTest("a send still waiting for a free connection when close() is called fails as MailTransportError, naming the closed pool, while the sends holding every connection wait for the server's answer", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = server.smtpDriver({ pool: true });

        for (let heldMessage = 1; heldMessage <= POOLED_CONNECTION_LIMIT; heldMessage += 1)
        {
            server.leaveNextMessageUnanswered();
        }

        const heldSends = Array.from({ length: POOLED_CONNECTION_LIMIT }, async () => await driver.send(TestOutgoingMails.of()));
        const heldOutcomes = Promise.allSettled(heldSends);

        await server.waitForMessagesAwaitingAnswer(POOLED_CONNECTION_LIMIT);

        const waitingSend = FailureCapture.rejection(
            async () => await driver.send(TestOutgoingMails.of({ subject: "waiting for a connection" })),
            MailTransportError
        );

        // Given time to open one, it opens no sixth connection: it waits for one of the five to be free.
        expect(await isStillPending(waitingSend, 200)).toBe(true);
        expect(server.connectionsAccepted).toBe(POOLED_CONNECTION_LIMIT);

        await driver.close();

        const waitingFailure = await waitingSend;

        expect(waitingFailure.transportCode).toBeNull();
        expect(waitingFailure.message).toContain("Connection pool was closed");
        expect(await isStillPending(Promise.race(heldSends), 200)).toBe(true);

        await server.stop();

        expect((await heldOutcomes).map((outcome) => outcome.status === "rejected" && outcome.reason instanceof MailRejectedError))
            .toEqual(Array.from({ length: POOLED_CONNECTION_LIMIT }, () => true));
        expect(server.mails).toEqual([]);
    });
});

describe("SmtpMailDriver with pooled connections — a process that sent pooled mail", () =>
{
    LocalSmtpServer.installTeardown();
    SubprocessApp.installTeardown();

    liveTest("a process that closes its pooled driver once it has sent exits on its own straight away, though its idle timeout is long", async () =>
    {
        const server = await LocalSmtpServer.start();
        const outcome = await runSendingProcess(server, { isPooled: true, idleTimeoutMs: 20_000, closesDriver: true });

        expect(outcome.exitedAfterMs).toBeLessThan(2_000);
        expect([outcome.exit, outcome.standardOutput.trim(), outcome.standardError])
            .toEqual([{ exitCode: 0, signalCode: null }, "sent three mails", ""]);
        expect(server.connectionsAccepted).toBe(1);
    }, PROCESS_CASE_TIMEOUT_MS);

    liveTest("a process that never closes its pooled driver stays running while the connection is open, and exits only once the connection has been idle for the mailer's idleTimeout", async () =>
    {
        const server = await LocalSmtpServer.start();
        const idleTimeoutMs = 1_500;
        const outcome = await runSendingProcess(server, { isPooled: true, idleTimeoutMs: idleTimeoutMs, closesDriver: false }, async (sendingProcess) =>
        {
            await expect(sendingProcess.waitForExit(500)).rejects.toThrow(`pid ${sendingProcess.pid} had not exited`);
            expect(server.openConnections).toBe(1);
        });

        // A little under the timeout, which starts when the third mail's answer reaches the process.
        expect(outcome.exitedAfterMs).toBeGreaterThanOrEqual(idleTimeoutMs - 150);
        expect(outcome.exitedAfterMs).toBeLessThan(idleTimeoutMs + 3_000);
        expect([outcome.exit, outcome.standardOutput.trim(), outcome.standardError])
            .toEqual([{ exitCode: 0, signalCode: null }, "sent three mails", ""]);
        await server.waitForOpenConnections(0, 2_000);
    }, PROCESS_CASE_TIMEOUT_MS);

    liveTest("a process that sent unpooled mail exits on its own straight away without closing its driver, since each mail closed its own connection", async () =>
    {
        const server = await LocalSmtpServer.start();
        const outcome = await runSendingProcess(server, { isPooled: false, idleTimeoutMs: 20_000, closesDriver: false });

        expect(outcome.exitedAfterMs).toBeLessThan(2_000);
        expect([outcome.exit, outcome.standardError]).toEqual([{ exitCode: 0, signalCode: null }, ""]);
        expect(server.connectionsAccepted).toBe(3);
    }, PROCESS_CASE_TIMEOUT_MS);
});
