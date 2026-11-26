import { beforeAll, describe, expect, test } from "bun:test";

import { MailEncryption } from "@voltis/modules/Mail/Enums/MailEncryption";
import { MailClosedError } from "@voltis/modules/Mail/Errors/MailClosedError";
import { MailRejectedError } from "@voltis/modules/Mail/Errors/MailRejectedError";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { TestCertificate } from "@voltis/modules/Testing/Internal/Mail/TestCertificate";
import { TestOutgoingMails } from "@voltis/modules/Testing/Internal/Mail/TestOutgoingMails";

/**
 * The local mail server every SMTP test sends to: what it records of a
 * mail, the logins it counts, each refusal, stall, delayed answer or
 * dropped connection a case can tell it to give, and the waits for the
 * messages it is holding and the connections open to it, as the
 * framework's own SMTP driver meets them; the SMTP driver it builds for
 * itself, its send of one mail through a driver, and the Mail module it
 * builds to send to it; the silent listener, which accepts a connection
 * and never speaks; and its lookup of a message's header fields by name.
 *
 * How the driver maps what the server does to its own errors is the SMTP
 * driver's suite's to pin; this file pins what the server itself did.
 *
 * Runs only under the open gate (`bun run test:mail:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);

const LOGIN = { username: "mailer", password: "local-test-password" } as const;

let certificate: TestCertificate;

/** A bare TCP connection a case opened, with what has come back over it and whether the other end has closed it. */
type RawConnection = {
    readonly socket: Bun.Socket<undefined>;
    readonly answerSoFar: () => string;
    readonly isClosed: () => boolean;
};

/** Opens a bare TCP connection to `port` on 127.0.0.1, which keeps what comes back and notes when it is closed. */
async function openRawConnection(port: number): Promise<RawConnection>
{
    let answer = "";
    let isClosed = false;
    const socket = await Bun.connect<undefined>({
        hostname: LocalSmtpServer.HOST,
        port: port,
        socket: {
            data: function(_socket, chunk: Uint8Array): void
            {
                answer += new TextDecoder("utf-8").decode(chunk);
            },
            close: function(): void
            {
                isClosed = true;
            },
        },
    });

    return { socket: socket, answerSoFar: () => answer, isClosed: () => isClosed };
}

/** Waits up to `timeoutMs` for `connection` to be closed by the other end, and says whether it was. */
async function closedWithin(connection: RawConnection, timeoutMs: number): Promise<boolean>
{
    const deadline = performance.now() + timeoutMs;

    while (connection.isClosed() === false && performance.now() < deadline)
    {
        await Bun.sleep(10);
    }

    return connection.isClosed();
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    certificate = await TestCertificate.create();
});

describe("LocalSmtpServer — starting and what it records", () =>
{
    LocalSmtpServer.installTeardown();

    liveTest("each server listens on 127.0.0.1 on a port of its own, and mailerConfig() names that address and the encryption it speaks", async () =>
    {
        const plain = await LocalSmtpServer.start();
        const encrypted = await LocalSmtpServer.start({ encryption: MailEncryption.Tls, certificate: certificate });

        expect(plain.port).not.toBe(encrypted.port);
        expect(plain.mailerConfig()).toEqual({ driver: "smtp", host: "127.0.0.1", port: plain.port, encryption: MailEncryption.None });
        expect(encrypted.mailerConfig({ pool: true })).toEqual({
            driver: "smtp", host: "127.0.0.1", port: encrypted.port, encryption: MailEncryption.Tls, pool: true,
        });
    });

    liveTest("a mail the driver sends is recorded with the envelope as the server saw it, the source as UTF-8, and the parsed message, a bcc recipient in the envelope alone", async () =>
    {
        const server = await LocalSmtpServer.start();
        const mail = TestOutgoingMails.of({
            subject: "Grüße \u{1F642}",
            to: [{ address: "to@example.test", name: "To" }],
            bcc: [{ address: "hidden@example.test", name: null }],
            html: "<p><img src=\"cid:logo@example.test\" alt=\"\"></p>",
            attachments: [TestOutgoingMails.embeddedImage("logo@example.test")],
        });

        await LocalSmtpServer.sendAndClose(server.smtpDriver(), mail);

        const [received] = await server.waitForMails(1);

        expect(received?.envelopeSender).toBe("sender@example.test");
        expect(received?.envelopeRecipients).toEqual(["to@example.test", "hidden@example.test"]);
        expect(received?.loggedInAs).toBeNull();
        expect(received?.isEncrypted).toBe(false);
        expect(received?.parsed.messageId).toBe(mail.messageId);
        expect(received?.parsed.subject).toBe("Grüße \u{1F642}");
        expect(received?.parsed.bcc).toBeUndefined();
        // The cid: link is left as it was sent, so a case can read what the email itself carries.
        expect(received?.parsed.html).toContain("cid:logo@example.test");
        expect(received?.parsed.attachments.map((attachment) => attachment.cid)).toEqual(["logo@example.test"]);
        expect(received?.source).toContain(`Message-ID: ${mail.messageId}`);
    });

    liveTest("headerFields lists the message's own header fields in the order they arrived, still encoded, with a folded field joined back onto one value", async () =>
    {
        const server = await LocalSmtpServer.start();
        // Long enough that the encoded subject is folded over several lines.
        const longSubject = `Grüße ${"und noch mehr ".repeat(12)}\u{1F642}`;
        const mail = TestOutgoingMails.of({
            subject: longSubject,
            html: "<p>An HTML body beside the text one, so the message is in parts.</p>",
            headers: [{ name: "X-Campaign", value: "spring" }],
        });

        await LocalSmtpServer.sendAndClose(server.smtpDriver(), mail);

        const [received] = await server.waitForMails(1);
        const headerFields = received?.headerFields ?? [];
        const subjectFields = headerFields.filter((field) => field.name === "Subject");

        expect(received?.source).toMatch(/\r\nSubject: [^\r]*\r\n[ \t]/);
        expect(subjectFields).toHaveLength(1);
        // The folded lines' encoded words, joined back on with the space that began each continuation line.
        expect(subjectFields[0]?.value).toMatch(/^=\?UTF-8\?.*\?= =\?UTF-8\?.*\?=$/);
        expect(headerFields.filter((field) => /^[A-Za-z0-9-]+$/.test(field.name) === false)).toEqual([]);
        expect(received?.parsed.subject).toBe(longSubject);
        expect(headerFields.find((field) => field.name === "Message-ID")?.value).toBe(mail.messageId);
        expect(headerFields.find((field) => field.name === "X-Campaign")?.value).toBe("spring");
        // The header block ends at the first empty line, so no part boundary or part header of the body is read as a field.
        expect(headerFields.filter((field) => field.name.startsWith("--"))).toEqual([]);
        expect(headerFields.map((field) => field.name)).not.toContain("Content-Transfer-Encoding");
    });

    liveTest("waitForMails() resolves with every mail once the count has arrived, and fails saying how many arrived when they have not", async () =>
    {
        const server = await LocalSmtpServer.start();

        await LocalSmtpServer.sendAndClose(server.smtpDriver());

        expect(await server.waitForMails(1, 1_000)).toHaveLength(1);

        const unmetWait = await FailureCapture.rejection(async () => await server.waitForMails(2, 200), Error);

        expect(unmetWait.message).toContain("received 1 of the 2 mails waited for within 200ms");
    });

    liveTest("a server that needs encryption refuses to start without a certificate, naming TestCertificate", async () =>
    {
        const refusal = await FailureCapture.rejection(async () => await LocalSmtpServer.start({ encryption: MailEncryption.StartTls }), Error);

        expect(refusal.message).toContain("needs a certificate: pass one made by TestCertificate.create()");
    });

    liveTest("a stopped server's port is no longer read, and stopping it again is harmless", async () =>
    {
        const server = await LocalSmtpServer.start();

        await server.stop();
        await server.stop();

        expect(FailureCapture.thrown(() => server.port, Error).message).toBe("The local SMTP server is not listening.");
    });

    liveTest("closedPortMailerConfig() names 127.0.0.1 and a port nothing listens on, which refuses a connection, and leaves a server started before it alone", async () =>
    {
        const listening = await LocalSmtpServer.start();
        const closedPortConfig = await LocalSmtpServer.closedPortMailerConfig();
        const closedPort = closedPortConfig.port;

        expect(closedPortConfig).toEqual({ driver: "smtp", host: "127.0.0.1", port: expect.any(Number), encryption: MailEncryption.None });

        if (closedPort === undefined)
        {
            throw new Error("closedPortMailerConfig() named no port.");
        }

        const connectionRefusal = await FailureCapture.rejection(async () => await openRawConnection(closedPort));

        expect(closedPort).not.toBe(listening.port);
        expect(connectionRefusal).toMatchObject({ code: "ECONNREFUSED" });
        expect(listening.connectionsAccepted).toBe(0);
    });
});

describe("LocalSmtpServer — the logins it counts, and the drivers and Mail modules it builds", () =>
{
    LocalSmtpServer.installTeardown();

    liveTest("loginAttempts counts each login a client tried, the one the server accepted and the one it refused, and none for a client that sent no login", async () =>
    {
        const server = await LocalSmtpServer.start({ login: LOGIN });
        const serverWithNoLogin = await LocalSmtpServer.start();

        await LocalSmtpServer.sendAndClose(server.smtpDriver());

        expect(server.loginAttempts).toBe(1);

        await FailureCapture.rejection(async () => await LocalSmtpServer.sendAndClose(server.smtpDriver({ password: "not-the-password" })));
        await LocalSmtpServer.sendAndClose(serverWithNoLogin.smtpDriver());

        expect([server.loginAttempts, serverWithNoLogin.loginAttempts]).toEqual([2, 0]);
        expect(server.mails.map((received) => received.loggedInAs)).toEqual([LOGIN.username]);
        expect(serverWithNoLogin.mails.map((received) => received.loggedInAs)).toEqual([null]);
    });

    liveTest("smtpDriver() builds the driver for mailerConfig() with the overrides over it, trusting the certificate the server was started with, so it sends over 'tls' though no system authority issued that certificate", async () =>
    {
        const encrypted = await LocalSmtpServer.start({ encryption: MailEncryption.Tls, certificate: certificate });
        const plain = await LocalSmtpServer.start();
        const pooledDriver = plain.smtpDriver({ pool: true });

        await LocalSmtpServer.sendAndClose(encrypted.smtpDriver());

        try
        {
            await pooledDriver.send(TestOutgoingMails.of({ subject: "first" }));
            await pooledDriver.send(TestOutgoingMails.of({ subject: "second" }));
        }
        finally
        {
            await pooledDriver.close();
        }

        expect((await encrypted.waitForMails(1)).map((received) => received.isEncrypted)).toEqual([true]);
        // The pool override reached the driver: both mails went over one connection.
        expect([plain.connectionsAccepted, plain.mails.length]).toEqual([1, 2]);
    });

    liveTest("sendAndClose() resolves with the send's receipt, and rejects with what the send threw, unchanged, closing the driver either way", async () =>
    {
        const server = await LocalSmtpServer.start();
        const receipt = await LocalSmtpServer.sendAndClose(server.smtpDriver({ pool: true }), TestOutgoingMails.of({ subject: "accepted" }));

        // A pooled connection stays open for the mailer's idle timeout, 30 seconds, unless its driver is closed.
        await server.waitForOpenConnections(0);
        server.refuseNextMessage(554);

        const refusal = await FailureCapture.rejection(
            async () => await LocalSmtpServer.sendAndClose(server.smtpDriver({ pool: true }), TestOutgoingMails.of({ subject: "refused" })),
            MailRejectedError
        );

        await server.waitForOpenConnections(0);

        expect(receipt.accepted).toEqual(["recipient@example.test"]);
        expect(refusal.responseCode).toBe(554);
        expect(server.mails.map((received) => received.parsed.subject)).toEqual(["accepted"]);
    });

    liveTest("createMailTestWiring() builds a Mail module whose default mailer sends to the server with the overrides over its config, and stopAll() closes it", async () =>
    {
        const server = await LocalSmtpServer.start({ login: LOGIN });
        const wiring = await server.createMailTestWiring({ mailerOverrides: { pool: true } });

        await wiring.manager.to("ada@example.test").send({ subject: "Through the module", text: "body" });
        await wiring.manager.to("ada@example.test").send({ subject: "Again", text: "body" });

        expect(wiring.settings.defaultMailerName).toBe(LocalSmtpServer.MAILER_NAME);
        expect(server.mails.map((received) => [received.parsed.subject, received.loggedInAs, received.envelopeRecipients])).toEqual([
            ["Through the module", LOGIN.username, ["ada@example.test"]],
            ["Again", LOGIN.username, ["ada@example.test"]],
        ]);
        // The pool override reached the driver the module built: both mails went over one connection.
        expect(server.connectionsAccepted).toBe(1);

        await LocalSmtpServer.stopAll();

        const refusal = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send({ subject: "After the teardown", text: "body" }),
            MailClosedError
        );

        expect(refusal.message).toContain("the Mail module has closed its connections");
    });
});

describe("LocalSmtpServer — the refusals and stalls a case schedules", () =>
{
    LocalSmtpServer.installTeardown();

    liveTest("a recipient refused with no number of times given is refused in every mail, and nothing is kept", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = server.smtpDriver();

        server.refuseRecipient("recipient@example.test");

        try
        {
            await FailureCapture.rejection(async () => await driver.send(TestOutgoingMails.of({ subject: "first" })));
            await FailureCapture.rejection(async () => await driver.send(TestOutgoingMails.of({ subject: "second" })));
        }
        finally
        {
            await driver.close();
        }

        expect(server.connectionsAccepted).toBe(2);
        expect(server.mails).toEqual([]);
    });

    liveTest("a recipient refused with a times limit is refused that many times with its code, then accepted, as a greylisting server accepts a retry", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = server.smtpDriver();

        server.refuseRecipient("recipient@example.test", { responseCode: 451, times: 1 });

        try
        {
            const firstTry = await FailureCapture.rejection(async () => await driver.send(TestOutgoingMails.of({ subject: "first try" })), MailRejectedError);

            expect(firstTry.responseCode).toBe(451);
            await driver.send(TestOutgoingMails.of({ subject: "second try" }));
        }
        finally
        {
            await driver.close();
        }

        expect((await server.waitForMails(1)).map((received) => received.parsed.subject)).toEqual(["second try"]);
    });

    liveTest("refuseNextMessage() refuses one message after its data with the code it is given, and the next is accepted", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = server.smtpDriver();

        server.refuseNextMessage();

        try
        {
            const rejection = await FailureCapture.rejection(async () => await driver.send(TestOutgoingMails.of({ subject: "refused" })), MailRejectedError);

            // 554 when the case names no code.
            expect(rejection.responseCode).toBe(554);
            await driver.send(TestOutgoingMails.of({ subject: "accepted" }));
        }
        finally
        {
            await driver.close();
        }

        expect((await server.waitForMails(1)).map((received) => received.parsed.subject)).toEqual(["accepted"]);
    });

    liveTest("refuseNextConnection() refuses one connection at its greeting, counts it among the connections accepted, and accepts the next", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = server.smtpDriver();

        server.refuseNextConnection();

        try
        {
            await FailureCapture.rejection(async () => await driver.send(TestOutgoingMails.of({ subject: "refused connection" })));
            await driver.send(TestOutgoingMails.of({ subject: "accepted" }));
        }
        finally
        {
            await driver.close();
        }

        expect(server.connectionsAccepted).toBe(2);
        expect((await server.waitForMails(1)).map((received) => received.parsed.subject)).toEqual(["accepted"]);
    });

    liveTest("dropNextMessage() takes one message's data and closes its connection without answering, recording nothing and holding no answer, and the next message is accepted", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = server.smtpDriver();

        server.dropNextMessage();

        try
        {
            await FailureCapture.rejection(async () => await driver.send(TestOutgoingMails.of({ subject: "dropped" })));

            expect(server.mails).toEqual([]);
            expect(server.messagesAwaitingAnswer).toBe(0);
            await server.waitForOpenConnections(0);

            await driver.send(TestOutgoingMails.of({ subject: "accepted" }));
        }
        finally
        {
            await driver.close();
        }

        expect(server.mails.map((received) => received.parsed.subject)).toEqual(["accepted"]);
        expect(server.connectionsAccepted).toBe(2);
    });

    liveTest("a message left unanswered keeps the send waiting until the server stops, which answers it with a failure at once", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = server.smtpDriver();

        server.leaveNextMessageUnanswered();

        try
        {
            const sending = FailureCapture.rejection(async () => await driver.send(TestOutgoingMails.of()), MailRejectedError);

            expect(await Promise.race([sending.then(() => "settled"), Bun.sleep(300).then(() => "still waiting")])).toBe("still waiting");

            const stoppedAt = performance.now();

            await server.stop();

            const stoppedAnswer = await sending;

            // The server's own answer, not the closing of the connection, which would give its 421 instead.
            expect(stoppedAnswer.message).toContain("The local test server is stopping");
            expect(performance.now() - stoppedAt).toBeLessThan(LocalSmtpServer.STOP_TIMEOUT_MS);
        }
        finally
        {
            await driver.close();
        }

        expect(server.mails).toEqual([]);
    });
});

describe("LocalSmtpServer — answers held back for a while, and the waits for what it holds", () =>
{
    LocalSmtpServer.installTeardown();

    liveTest("delayNextMessageAnswer() holds one message's answer for the delay, counting it as awaiting an answer, then accepts and records it, and answers the next at once", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = server.smtpDriver();

        server.delayNextMessageAnswer(400);

        try
        {
            const startedAt = performance.now();
            const sending = driver.send(TestOutgoingMails.of({ subject: "delayed" }));

            await server.waitForMessagesAwaitingAnswer(1);

            expect(server.messagesAwaitingAnswer).toBe(1);
            expect(server.mails).toEqual([]);
            expect((await sending).accepted).toEqual(["recipient@example.test"]);
            // A little under the 400ms delay, so a timer that fires a few milliseconds early still passes.
            expect(performance.now() - startedAt).toBeGreaterThanOrEqual(350);
            expect(server.messagesAwaitingAnswer).toBe(0);

            const nextStartedAt = performance.now();

            await driver.send(TestOutgoingMails.of({ subject: "at once" }));

            expect(performance.now() - nextStartedAt).toBeLessThan(350);
        }
        finally
        {
            await driver.close();
        }

        expect(server.mails.map((received) => received.parsed.subject)).toEqual(["delayed", "at once"]);
    });

    liveTest("a delayed answer gives the refusal a case scheduled once the delay ends, and records nothing", async () =>
    {
        const server = await LocalSmtpServer.start();

        server.delayNextMessageAnswer(200);
        server.refuseNextMessage(554);

        const rejection = await FailureCapture.rejection(async () => await LocalSmtpServer.sendAndClose(server.smtpDriver()), MailRejectedError);

        expect(rejection.responseCode).toBe(554);
        expect(server.mails).toEqual([]);
    });

    liveTest("a delayed answer still to come when the server stops is answered with a failure at once, and nothing is recorded", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = server.smtpDriver();

        server.delayNextMessageAnswer(60_000);

        try
        {
            const sending = FailureCapture.rejection(async () => await driver.send(TestOutgoingMails.of()), MailRejectedError);

            await server.waitForMessagesAwaitingAnswer(1);

            const stoppedAt = performance.now();

            await server.stop();

            const stoppedAnswer = await sending;

            // The server's own answer, not the closing of the connection, which would give its 421 instead.
            expect(stoppedAnswer.message).toContain("The local test server is stopping");
            expect(performance.now() - stoppedAt).toBeLessThan(LocalSmtpServer.STOP_TIMEOUT_MS);
            expect(server.messagesAwaitingAnswer).toBe(0);
        }
        finally
        {
            await driver.close();
        }

        expect(server.mails).toEqual([]);
    });

    liveTest("waitForMessagesAwaitingAnswer() counts a message left unanswered, and fails saying how many it holds when the count is not reached", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = server.smtpDriver();

        server.leaveNextMessageUnanswered();

        try
        {
            const sending = FailureCapture.rejection(async () => await driver.send(TestOutgoingMails.of()));

            await server.waitForMessagesAwaitingAnswer(1);

            const unmetWait = await FailureCapture.rejection(async () => await server.waitForMessagesAwaitingAnswer(2, 200), Error);

            expect(unmetWait.message).toContain("holds the answer to 1 messages, not the 2 waited for within 200ms");

            await server.stop();
            await sending;
        }
        finally
        {
            await driver.close();
        }
    });

    liveTest("waitForOpenConnections() resolves once a client closes the connection it kept open, and fails saying how many are open when the count is not reached", async () =>
    {
        const server = await LocalSmtpServer.start();
        const pooledDriver = server.smtpDriver({ pool: true });

        try
        {
            await pooledDriver.send(TestOutgoingMails.of());

            await server.waitForOpenConnections(1);

            const unmetWait = await FailureCapture.rejection(async () => await server.waitForOpenConnections(0, 200), Error);

            expect(unmetWait.message).toContain("has 1 connections open, not the 0 waited for within 200ms");
        }
        finally
        {
            await pooledDriver.close();
        }

        await server.waitForOpenConnections(0);

        expect(server.openConnections).toBe(0);
    });
});

describe("LocalSmtpServer — the silent listener, and the header lookup", () =>
{
    LocalSmtpServer.installTeardown();

    liveTest("startSilentListener() accepts a connection on 127.0.0.1, keeps what the client sent and writes nothing back, and its mailer config names that port with 'tls'", async () =>
    {
        const listener = LocalSmtpServer.startSilentListener();
        const connection = await openRawConnection(listener.port);

        try
        {
            connection.socket.write("EHLO client.example.test\r\n");
            await Bun.sleep(300);

            expect(connection.answerSoFar()).toBe("");
            expect(connection.isClosed()).toBe(false);
            expect(listener.receivedChunks.map((chunk) => new TextDecoder("utf-8").decode(chunk)).join("")).toBe("EHLO client.example.test\r\n");
        }
        finally
        {
            connection.socket.end();
        }

        expect(listener.mailerConfig).toEqual({ driver: "smtp", host: "127.0.0.1", port: listener.port, encryption: MailEncryption.Tls });
    });

    liveTest("stopAll() stops a silent listener, closing the connection it holds, and its port then refuses a connection", async () =>
    {
        const listener = LocalSmtpServer.startSilentListener();
        const connection = await openRawConnection(listener.port);

        await LocalSmtpServer.stopAll();

        expect(await closedWithin(connection, 1_000)).toBe(true);
        expect(await FailureCapture.rejection(async () => await openRawConnection(listener.port))).toMatchObject({ code: "ECONNREFUSED" });
    });

    liveTest("headerFieldsNamed() finds a message's header fields by name in any case, and none for a header the message does not carry", async () =>
    {
        const server = await LocalSmtpServer.start();
        const mail = TestOutgoingMails.of({ headers: [{ name: "X-Campaign", value: "spring" }] });

        await LocalSmtpServer.sendAndClose(server.smtpDriver(), mail);

        const [received] = await server.waitForMails(1);

        if (received === undefined)
        {
            throw new Error("The server received no mail.");
        }

        expect(LocalSmtpServer.headerFieldsNamed(received, "x-campaign")).toEqual([{ name: "X-Campaign", value: "spring" }]);
        expect(LocalSmtpServer.headerFieldsNamed(received, "MESSAGE-ID")).toEqual([{ name: "Message-ID", value: mail.messageId }]);
        expect(LocalSmtpServer.headerFieldsNamed(received, "Bcc")).toEqual([]);
    });
});
