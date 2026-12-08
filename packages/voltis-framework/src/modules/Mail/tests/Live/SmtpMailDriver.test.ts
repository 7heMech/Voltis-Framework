import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { Duration } from "@voltis/modules/DateTime/Duration";
import { JsonFormatter } from "@voltis/modules/Logging/Formatters/JsonFormatter";
import type { SmtpMailerConfig } from "@voltis/modules/Mail/Config/MailConfig";
import type { SmtpMailDriver } from "@voltis/modules/Mail/Drivers/Smtp/SmtpMailDriver";
import { MailEncryption } from "@voltis/modules/Mail/Enums/MailEncryption";
import { MailRejectedError } from "@voltis/modules/Mail/Errors/MailRejectedError";
import { MailTransportError } from "@voltis/modules/Mail/Errors/MailTransportError";
import type { OutgoingMail } from "@voltis/modules/Mail/Types/OutgoingMail";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { createWrittenTestLogRecord, flushTestLogger, installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import type { ReceivedMail } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { TestCertificate } from "@voltis/modules/Testing/Internal/Mail/TestCertificate";
import { TestOutgoingMails } from "@voltis/modules/Testing/Internal/Mail/TestOutgoingMails";

/**
 * The SMTP driver against a real mail server on the machine: how it
 * judges whether a server's refusal is permanent or temporary; each
 * encryption mode, with the server's certificate checked, both its chain
 * and the name it was issued for, and a server that offers no STARTTLS
 * refused with nothing sent in plain text, a login included; a login the
 * server accepts or refuses, and that the password reaches no error, no
 * event, no log record and no console line; a server that cannot be
 * reached, refuses the connection, never answers the TLS handshake, is
 * slow to greet, is slow to answer, drops the connection after the
 * message's data, or is abandoned by an abort signal; and what the server
 * receives of a mail: its envelope, with a recipient the server refused
 * left out and listed in the receipt, its headers, the message id the
 * call made among them, both bodies as UTF-8, its attachments and
 * embedded files, and a file of several megabytes.
 *
 * What every driver owes the Mail module, a receipt naming each recipient
 * and a mail handed over once under its own message id, is the mail
 * driver contract's, run for this driver in `SmtpMailDriverContract`.
 *
 * Runs only under the open gate (`bun run test:mail:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);

const LOGIN = { username: "mailer", password: "smtp-Pa55word-kept-out-of-every-message" } as const;

/** Text with accented letters, a CJK word, two emoji and a word in Hebrew, which reads right to left. */
const MULTILINGUAL_TEXT: string = "Grüße, Zoë — 日本語 \u{1F642}\u{1F389} שלום";

/** Four mebibytes, a file far larger than a mail body. */
const LARGE_ATTACHMENT_BYTES: number = 4 * 1024 * 1024;

/** The one name the certificate for another server is issued for, which the local server's address is not. */
const OTHER_SERVER_NAME: string = "other.example.test";

/** How deep `Bun.inspect()` writes out what a thrown value or a log record holds, when the password is looked for in it. */
const INSPECTION_DEPTH: number = 8;

let certificate: TestCertificate;

/** A certificate issued for `OTHER_SERVER_NAME` alone; made in `beforeAll()` with the gate open. */
let certificateForAnotherServer: TestCertificate;

/** The capturing logger the cases through the manager run under; `null` outside them. */
let logCapture: { readonly transport: CapturingTransport; readonly restore: () => void } | null = null;

/**
 * Every record the capturing logger holds, written out as one string with
 * `Bun.inspect()`, which writes an Error in a record's context with its
 * message and stack, and every value nested in the context or the extra.
 */
async function everythingLogged(): Promise<string>
{
    if (logCapture === null)
    {
        throw new Error("No capturing logger is installed: everythingLogged() is for the cases through the manager.");
    }

    await flushTestLogger();

    return logCapture.transport.records()
        .map((record) => Bun.inspect([record.channel, record.message, record.context, record.extra], { depth: INSPECTION_DEPTH }))
        .join("\n");
}

/**
 * Sends `mail` through `driver`, closes the driver whatever happens, and
 * hands back the `MailTransportError` the send failed with; fails naming
 * what happened otherwise.
 */
async function transportFailureOf(driver: SmtpMailDriver, mail: OutgoingMail = TestOutgoingMails.of(), signal?: AbortSignal): Promise<MailTransportError>
{
    return await FailureCapture.rejection(async () => await LocalSmtpServer.sendAndClose(driver, mail, signal), MailTransportError);
}

/**
 * `server`'s mailer config with no `encryption` at all, so the driver
 * takes the mailer's default, `'starttls'`; with the server's login when
 * it takes one.
 */
function mailerConfigNamingNoEncryption(server: LocalSmtpServer): SmtpMailerConfig
{
    const mailerConfig = server.mailerConfig();

    return {
        driver: "smtp",
        host: mailerConfig.host,
        port: server.port,
        username: mailerConfig.username ?? null,
        password: mailerConfig.password ?? null,
    };
}

/** The one mail `server` received; fails when it received none or several. */
async function onlyMailReceivedBy(server: LocalSmtpServer): Promise<ReceivedMail>
{
    const receivedMails = await server.waitForMails(1);

    expect(receivedMails).toHaveLength(1);

    return receivedMails[0] as ReceivedMail;
}

/** The `MailRejectedError` sending one mail to `recipients` failed with, the server set up by `refuse` first. */
async function refusalOf(recipients: readonly string[], refuse: (server: LocalSmtpServer) => void): Promise<MailRejectedError>
{
    const server = await LocalSmtpServer.start();

    refuse(server);

    return await FailureCapture.rejection(
        async () => await LocalSmtpServer.sendAndClose(
            server.smtpDriver(),
            TestOutgoingMails.of({ to: recipients.map((address) => ({ address: address, name: null })) })
        ),
        MailRejectedError
    );
}

/**
 * The password as it could be written: as it is, base64 encoded on its
 * own as `AUTH LOGIN` sends it, and inside the base64 token `AUTH PLAIN`
 * sends, which carries the username beside it.
 */
function writtenFormsOfThePassword(): readonly string[]
{
    const separator = String.fromCharCode(0);

    return [
        LOGIN.password,
        Buffer.from(LOGIN.password, "utf8").toString("base64"),
        Buffer.from(`${separator}${LOGIN.username}${separator}${LOGIN.password}`, "utf8").toString("base64"),
    ];
}

/**
 * Every piece of text a thrown value carries, as one string: its message
 * and stack; the value as `Bun.inspect()` writes it, with its fields and
 * its cause, and every field, cause and Error nested inside them, each
 * Error with its message and stack, to `INSPECTION_DEPTH`; and each of its
 * own fields written the same way, those it does not list included, such
 * as the cause an Error is given when it is made.
 */
function everyTextCarriedBy(thrown: unknown): string
{
    if (typeof thrown !== "object" || thrown === null)
    {
        return String(thrown);
    }

    const fieldTexts = Object.getOwnPropertyNames(thrown)
        .map((fieldName) => Bun.inspect(Reflect.get(thrown, fieldName), { depth: INSPECTION_DEPTH }));

    return [String(thrown), String(Reflect.get(thrown, "stack")), Bun.inspect(thrown, { depth: INSPECTION_DEPTH }), ...fieldTexts].join("\n");
}

/** Each form of the password `text` holds, so a failure names what leaked. */
function passwordFormsIn(text: string): readonly string[]
{
    return writtenFormsOfThePassword().filter((passwordForm) => text.includes(passwordForm));
}

/**
 * A header value written as UTF-8 encoded words, decoded back to the
 * text it carries. Each word is base64 (`B`) or quoted-printable (`Q`)
 * encoded bytes, and the white space between two words is not part of
 * the text. Bytes that are not UTF-8 throw, so a mangled value cannot
 * pass as decoded.
 */
function decodedEncodedWords(headerValue: string): string
{
    const encodedWordPattern = /=\?UTF-8\?([BQ])\?([^?]*)\?=/gi;
    const decodedBytes: number[] = [];

    for (const [, encoding, encodedText] of headerValue.matchAll(encodedWordPattern))
    {
        decodedBytes.push(...bytesOfEncodedWord(encoding ?? "", encodedText ?? ""));
    }

    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(decodedBytes));
}

/** The bytes one encoded word carries, from its encoding letter and its encoded text. */
function bytesOfEncodedWord(encoding: string, encodedText: string): Buffer
{
    if (encoding.toUpperCase() === "B")
    {
        return Buffer.from(encodedText, "base64");
    }

    // Quoted-printable: an underscore stands for a space, and =XX for the byte XX.
    const byteText = encodedText
        .replaceAll("_", " ")
        .replace(/=([0-9A-F]{2})/gi, (_, hexPair: string) => String.fromCharCode(Number.parseInt(hexPair, 16)));

    return Buffer.from(byteText, "latin1");
}

/** `byteLength` bytes the operating system chose at random, so a file that arrives reordered or cut short cannot match. */
function randomBytes(byteLength: number): Uint8Array
{
    const bytes = new Uint8Array(byteLength);
    // The most getRandomValues() fills in one call.
    const largestFill = 65_536;

    for (let offset = 0; offset < byteLength; offset += largestFill)
    {
        crypto.getRandomValues(bytes.subarray(offset, Math.min(offset + largestFill, byteLength)));
    }

    return bytes;
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    certificate = await TestCertificate.create();
    certificateForAnotherServer = await TestCertificate.create({ dnsNames: [OTHER_SERVER_NAME] });
});

describe("SmtpMailDriver — whether a refusal is permanent", () =>
{
    LocalSmtpServer.installTeardown();

    // Regression: every refusal was taken as permanent, so a queued mail a
    // greylisting server refused with 451 was never tried again.
    liveTest("a recipient refused with 451, as a server that greylists refuses a first try, is a temporary refusal", async () =>
    {
        const refused = await refusalOf(["ada@example.test"], (server) => server.refuseRecipient("ada@example.test", { responseCode: 451 }));

        expect(refused.isPermanent).toBe(false);
        expect(refused.responseCode).toBe(451);
        expect(refused.message).toContain("said the refusal is temporary");
    });

    liveTest("a logged refusal lists no recipient: the library's error, its cause, is limited to its codes and the command", async () =>
    {
        const refused = await refusalOf(["ada@example.test"], (server) => server.refuseRecipient("ada@example.test"));

        const logged = JSON.parse(new JsonFormatter().format(createWrittenTestLogRecord({ context: { error: refused } })));
        const causeProperties: Record<string, unknown> = logged.context.error.cause.properties ?? {};

        expect(Object.keys(logged.context.error.properties)).not.toContain("rejectedAddresses");
        expect(Object.keys(causeProperties).every((name) => ["code", "command", "responseCode"].includes(name))).toBe(true);
        expect(JSON.stringify(causeProperties)).not.toContain("ada@example.test");
    });

    liveTest("a recipient refused with 550, a mailbox the server does not have, is a permanent refusal", async () =>
    {
        const refused = await refusalOf(["ada@example.test"], (server) => server.refuseRecipient("ada@example.test"));

        expect(refused.isPermanent).toBe(true);
        expect(refused.responseCode).toBe(550);
        expect(refused.message).not.toContain("temporary");
    });

    liveTest("a message refused after its data with 452 is temporary, and with 554 permanent", async () =>
    {
        const temporary = await refusalOf(["ada@example.test"], (server) => server.refuseNextMessage(452));
        const permanent = await refusalOf(["ada@example.test"], (server) => server.refuseNextMessage(554));

        expect([temporary.isPermanent, temporary.responseCode]).toEqual([false, 452]);
        expect([permanent.isPermanent, permanent.responseCode]).toEqual([true, 554]);
    });

    liveTest("recipients refused with 451 and 550, in either order, make a temporary refusal, since sent again the mail may reach the first", async () =>
    {
        for (const [firstCode, secondCode] of [[451, 550], [550, 451]] as const)
        {
            const refused = await refusalOf(["first@example.test", "second@example.test"], (server) =>
            {
                server.refuseRecipient("first@example.test", { responseCode: firstCode });
                server.refuseRecipient("second@example.test", { responseCode: secondCode });
            });

            expect(refused.isPermanent).toBe(false);
            expect(refused.responseCode).toBe(451);
            expect([...refused.rejectedAddresses].sort()).toEqual(["first@example.test", "second@example.test"]);
        }
    });

    liveTest("two recipients refused with 550 and 553 make a permanent refusal", async () =>
    {
        const refused = await refusalOf(["ada@example.test", "missing@example.test"], (server) =>
        {
            server.refuseRecipient("ada@example.test", { responseCode: 550 });
            server.refuseRecipient("missing@example.test", { responseCode: 553 });
        });

        expect(refused.isPermanent).toBe(true);
    });

    liveTest("a refusal that carries no reply code, such as the library's own refusal of a mail to nobody, is permanent, since nothing says it would be accepted later", async () =>
    {
        // The module refuses a mail with no recipients before any driver
        // sees it, so the mail is handed to the driver directly.
        const refused = await refusalOf([], () => undefined);

        expect(refused.responseCode).toBeNull();
        expect(refused.isPermanent).toBe(true);
        expect(refused.message).not.toContain("temporary");
    });
});

describe("SmtpMailDriver — each encryption mode, with the server's certificate checked", () =>
{
    LocalSmtpServer.installTeardown();

    liveTest("'none' speaks plain text to a server that offers no STARTTLS, and the mail arrives over that unencrypted connection", async () =>
    {
        const server = await LocalSmtpServer.start();

        await LocalSmtpServer.sendAndClose(server.smtpDriver());

        expect((await onlyMailReceivedBy(server)).isEncrypted).toBe(false);
    });

    liveTest("'none' never upgrades, even to a server that offers STARTTLS", async () =>
    {
        const server = await LocalSmtpServer.start({ encryption: MailEncryption.StartTls, certificate: certificate });

        await LocalSmtpServer.sendAndClose(server.smtpDriver({ encryption: MailEncryption.None }));

        expect((await onlyMailReceivedBy(server)).isEncrypted).toBe(false);
    });

    liveTest("'starttls' upgrades the connection before the mail is sent, and 'tls' encrypts from the first byte, each checking the server's certificate against the authority the driver trusts", async () =>
    {
        for (const encryption of [MailEncryption.StartTls, MailEncryption.Tls])
        {
            const server = await LocalSmtpServer.start({ encryption: encryption, certificate: certificate });

            await LocalSmtpServer.sendAndClose(server.smtpDriver());

            expect((await onlyMailReceivedBy(server)).isEncrypted).toBe(true);
        }
    });

    liveTest("'starttls', and a mailer that names no encryption, are refused by a server that offers no STARTTLS, as MailTransportError (ETLS), with nothing sent in plain text", async () =>
    {
        const server = await LocalSmtpServer.start();

        for (const driver of [server.smtpDriver({ encryption: MailEncryption.StartTls }), LocalSmtpServer.smtpDriverFor(mailerConfigNamingNoEncryption(server))])
        {
            const refusal = await transportFailureOf(driver);

            expect(refusal.transportCode).toBe("ETLS");
            expect(refusal.message).toContain("STARTTLS");
        }

        expect(server.connectionsAccepted).toBe(2);
        expect(server.mails).toEqual([]);
    });

    liveTest("a certificate the driver does not trust is refused, over 'starttls' and over 'tls', as MailTransportError, with nothing sent", async () =>
    {
        for (const encryption of [MailEncryption.StartTls, MailEncryption.Tls])
        {
            const server = await LocalSmtpServer.start({ encryption: encryption, certificate: certificate });
            // Built as an app's driver is, trusting only the system's certificate authorities.
            const refusal = await transportFailureOf(LocalSmtpServer.smtpDriverFor(server.mailerConfig()));

            expect(refusal.transportCode).toBe("ESOCKET");
            expect(refusal.message).toContain("self signed certificate");
            expect(server.mails).toEqual([]);
        }
    });

    liveTest("a certificate the driver trusts, but issued for another server's name, is refused over 'starttls' and over 'tls' as MailTransportError, naming the address it does not cover, with nothing sent", async () =>
    {
        for (const encryption of [MailEncryption.StartTls, MailEncryption.Tls])
        {
            const server = await LocalSmtpServer.start({ encryption: encryption, certificate: certificateForAnotherServer });
            // The server's own driver trusts the certificate it was started with, so only the name can fail the check.
            const refusal = await transportFailureOf(server.smtpDriver());

            expect([encryption, refusal.transportCode]).toEqual([encryption, "ESOCKET"]);
            expect(refusal.message).toContain("does not match certificate's altnames: IP: 127.0.0.1 is not in the cert's list");
            expect(server.mails).toEqual([]);
        }
    });

    liveTest("'tls' pointed at a server that speaks plain text fails as MailTransportError, the TLS handshake refused for the server's plain reply, rather than sending unencrypted", async () =>
    {
        const server = await LocalSmtpServer.start();
        const refusal = await transportFailureOf(server.smtpDriver({ encryption: MailEncryption.Tls }));

        expect(refusal.transportCode).toBe("ESOCKET");
        expect(refusal.message).toContain("WRONG_VERSION_NUMBER");
        expect(server.mails).toEqual([]);
    });
});

describe("SmtpMailDriver — logging in", () =>
{
    LocalSmtpServer.installTeardown();

    liveTest("a login the server accepts is the one the mail is sent under, over each encryption mode", async () =>
    {
        for (const encryption of [MailEncryption.None, MailEncryption.StartTls, MailEncryption.Tls])
        {
            const server = await LocalSmtpServer.start({ encryption: encryption, certificate: certificate, login: LOGIN });

            await LocalSmtpServer.sendAndClose(server.smtpDriver());

            const received = await onlyMailReceivedBy(server);

            expect([received.loggedInAs, received.isEncrypted]).toEqual([LOGIN.username, encryption !== MailEncryption.None]);
        }
    });

    liveTest("a login the server refuses is MailTransportError (EAUTH), with nothing sent", async () =>
    {
        const server = await LocalSmtpServer.start({ encryption: MailEncryption.StartTls, certificate: certificate, login: LOGIN });
        const refusal = await transportFailureOf(server.smtpDriver({ password: `${LOGIN.password}-wrong` }));

        expect(refusal.transportCode).toBe("EAUTH");
        expect(refusal.message).toContain("Invalid login: 535");
        expect(server.loginAttempts).toBe(1);
        expect(server.mails).toEqual([]);
    });

    // The server refuses the session, not the mail, so the refusal is no
    // judgement of the mail and must not stop a queued mail being tried
    // again once the mailer's settings are put right.
    liveTest("a mailer with no login, pointed at a server that requires one, is refused at MAIL FROM with 530, which is MailTransportError rather than a refusal of the mail, with nothing sent", async () =>
    {
        const server = await LocalSmtpServer.start({ encryption: MailEncryption.StartTls, certificate: certificate, login: LOGIN });
        const refusal = await transportFailureOf(server.smtpDriver({ username: null, password: null }));

        expect(refusal.transportCode).toBe("EENVELOPE");
        expect(refusal.message).toContain("530 Error: authentication Required");
        expect(refusal.cause).toEqual(expect.objectContaining({ command: "MAIL FROM", responseCode: 530 }));
        expect(server.loginAttempts).toBe(0);
        expect(server.mails).toEqual([]);
    });

    liveTest("a refused login's error holds the password in no form, in its message, its stack, its fields or anything its cause carries", async () =>
    {
        const server = await LocalSmtpServer.start({ encryption: MailEncryption.StartTls, certificate: certificate, login: { ...LOGIN, password: "the-server-wants-another" } });
        const refusal = await transportFailureOf(server.smtpDriver({ password: LOGIN.password }));

        // The cause is the library's own error, kept for whoever debugs the failure.
        expect(refusal.cause).toBeInstanceOf(Error);
        expect(passwordFormsIn(everyTextCarriedBy(refusal))).toEqual([]);
    });

    liveTest("a mailer with a login, set to 'starttls' or naming no encryption, pointed at a server that takes a login but offers no STARTTLS, is refused as MailTransportError (ETLS) before it tries to log in, so the password is never sent in plain text", async () =>
    {
        const server = await LocalSmtpServer.start({ login: LOGIN });

        for (const driver of [server.smtpDriver({ encryption: MailEncryption.StartTls }), LocalSmtpServer.smtpDriverFor(mailerConfigNamingNoEncryption(server))])
        {
            const refusal = await transportFailureOf(driver);

            expect(refusal.transportCode).toBe("ETLS");
            expect(passwordFormsIn(everyTextCarriedBy(refusal))).toEqual([]);
        }

        // Each driver reached the server, and neither sent it a login: the check for STARTTLS comes first.
        expect([server.connectionsAccepted, server.loginAttempts]).toEqual([2, 0]);
        expect(server.mails).toEqual([]);
    });
});

describe("SmtpMailDriver — a login through the manager, and what reaches the log", () =>
{
    LocalSmtpServer.installTeardown();

    beforeEach(() =>
    {
        if (liveDatabaseTestsEnabled() === false)
        {
            return;
        }

        logCapture = installCapturingLogger();
    });

    afterEach(() =>
    {
        logCapture?.restore();
        logCapture = null;
    });

    // The wiring builds the driver as the module does, trusting no test
    // certificate, so these cases log in over a plain connection, which the
    // local server allows. The teardown closes both wirings.
    liveTest("a mail sent under an accepted login, and one refused because the server wants another password, leave the password out of the thrown error, the failure event, every log record and the console", async () =>
    {
        const acceptingServer = await LocalSmtpServer.start({ login: LOGIN });
        const refusingServer = await LocalSmtpServer.start({ login: { ...LOGIN, password: "the-server-wants-another" } });
        const acceptedWiring = await acceptingServer.createMailTestWiring();
        const refusedWiring = await refusingServer.createMailTestWiring({ mailerOverrides: { password: LOGIN.password } });
        const consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((methodName) => spyOn(console, methodName));

        try
        {
            await acceptedWiring.manager.to("ada@example.test").send({ subject: "Under the login", text: "body" });

            const refusal = await FailureCapture.rejection(
                async () => await refusedWiring.manager.to("ada@example.test").send({ subject: "Refused", text: "body" }),
                MailTransportError
            );
            const consoleText = consoleSpies
                .flatMap((consoleSpy) => consoleSpy.mock.calls.map((call) => call.map((argument) => Bun.inspect(argument, { depth: INSPECTION_DEPTH })).join(" ")))
                .join("\n");
            const failureEventMessages = refusedWiring.events.failedEvents().map((failedEvent) => failedEvent.errorMessage).join("\n");

            expect(refusal.transportCode).toBe("EAUTH");
            expect(refusedWiring.events.failedEvents()).toHaveLength(1);
            expect(passwordFormsIn(everyTextCarriedBy(refusal))).toEqual([]);
            expect(passwordFormsIn(failureEventMessages)).toEqual([]);
            expect(passwordFormsIn(await everythingLogged())).toEqual([]);
            expect(passwordFormsIn(consoleText)).toEqual([]);
        }
        finally
        {
            for (const consoleSpy of consoleSpies)
            {
                consoleSpy.mockRestore();
            }
        }

        expect((await onlyMailReceivedBy(acceptingServer)).loggedInAs).toBe(LOGIN.username);
        expect(refusingServer.mails).toEqual([]);
    });
});

describe("SmtpMailDriver — a server that cannot be reached, or does not answer in time", () =>
{
    LocalSmtpServer.installTeardown();

    liveTest("a port nothing listens on is MailTransportError (ESOCKET), naming the refused connection and keeping the library's error as its cause", async () =>
    {
        const refusal = await transportFailureOf(LocalSmtpServer.smtpDriverFor(await LocalSmtpServer.closedPortMailerConfig()));

        expect(refusal.transportCode).toBe("ESOCKET");
        expect(refusal.message).toContain("ECONNREFUSED");
        expect(refusal.mailerName).toBe(LocalSmtpServer.MAILER_NAME);
        expect(Reflect.get(refusal.cause as object, "code")).toBe("ESOCKET");
    });

    liveTest("a connection whose TLS handshake is never answered fails the send as MailTransportError (ETIMEDOUT) once the mailer's connectTimeout has passed, long before its greeting or idle timeout", async () =>
    {
        const listener = LocalSmtpServer.startSilentListener();
        const startedAt = performance.now();
        const refusal = await transportFailureOf(LocalSmtpServer.smtpDriverFor({
            ...listener.mailerConfig,
            connectTimeout: Duration.ofMilliseconds(250),
            greetingTimeout: Duration.ofMilliseconds(10_000),
            idleTimeout: Duration.ofMilliseconds(10_000),
        }));
        const waitedMs = performance.now() - startedAt;

        expect(refusal.transportCode).toBe("ETIMEDOUT");
        expect(refusal.message).toContain("Connection timeout");
        expect(waitedMs).toBeGreaterThanOrEqual(200);
        expect(waitedMs).toBeLessThan(1_500);
        // The driver had sent the first message of its TLS handshake, a record of type 22, and was waiting for the answer.
        expect(listener.receivedChunks[0]?.[0]).toBe(22);
    });

    liveTest("a connection the server closes after taking the message's data, without answering it, is MailTransportError (ECONNECTION), never a refusal of the mail, with nothing recorded", async () =>
    {
        const server = await LocalSmtpServer.start();

        server.dropNextMessage();

        const refusal = await transportFailureOf(server.smtpDriver());

        expect(refusal.transportCode).toBe("ECONNECTION");
        expect(refusal.message).toContain("Connection closed unexpectedly");
        expect(server.mails).toEqual([]);
    });

    liveTest("a connection the server refuses at its greeting is MailTransportError (EPROTOCOL), naming the server's 421, with nothing sent", async () =>
    {
        const server = await LocalSmtpServer.start();

        server.refuseNextConnection();

        const refusal = await transportFailureOf(server.smtpDriver());

        expect(refusal.transportCode).toBe("EPROTOCOL");
        expect(refusal.message).toContain("421");
        expect(server.mails).toEqual([]);
    });

    liveTest("a greeting slower than the mailer's greetingTimeout fails the send as MailTransportError (ETIMEDOUT) once that timeout has passed, with nothing sent", async () =>
    {
        const server = await LocalSmtpServer.start({ greetingDelayMs: 2_000 });
        const startedAt = performance.now();
        const refusal = await transportFailureOf(server.smtpDriver({
            greetingTimeout: Duration.ofMilliseconds(250),
            idleTimeout: Duration.ofMilliseconds(5_000),
        }));
        const waitedMs = performance.now() - startedAt;

        expect(refusal.transportCode).toBe("ETIMEDOUT");
        expect(refusal.message).toContain("Greeting never received");
        expect(waitedMs).toBeGreaterThanOrEqual(200);
        expect(waitedMs).toBeLessThan(1_500);
        expect(server.mails).toEqual([]);
    });

    liveTest("an answer to the message slower than the mailer's idleTimeout fails the send as MailTransportError (ETIMEDOUT) once that timeout has passed, with nothing recorded", async () =>
    {
        const server = await LocalSmtpServer.start();

        server.leaveNextMessageUnanswered();

        const startedAt = performance.now();
        const refusal = await transportFailureOf(server.smtpDriver({ idleTimeout: Duration.ofMilliseconds(300) }));
        const waitedMs = performance.now() - startedAt;

        expect(refusal.transportCode).toBe("ETIMEDOUT");
        expect(refusal.message).toContain("Timeout");
        expect(refusal.message).not.toContain("Greeting");
        expect(waitedMs).toBeGreaterThanOrEqual(250);
        expect(waitedMs).toBeLessThan(2_000);
        // The server took the message's data and held its answer, so the send was under way when it was given up.
        expect(server.messagesAwaitingAnswer).toBe(1);
        expect(server.mails).toEqual([]);
    });

    liveTest("an abort signal stops a send the server has not answered, as MailTransportError (EABORT), and a signal aborted before the send opens no connection at all", async () =>
    {
        const server = await LocalSmtpServer.start();
        const sendingController = new AbortController();

        server.leaveNextMessageUnanswered();

        const sending = transportFailureOf(server.smtpDriver(), TestOutgoingMails.of(), sendingController.signal);

        await server.waitForMessagesAwaitingAnswer(1);
        sendingController.abort();

        const stopped = await sending;
        const connectionsBefore = server.connectionsAccepted;
        const neverStarted = await transportFailureOf(server.smtpDriver(), TestOutgoingMails.of(), AbortSignal.abort());

        expect([stopped.transportCode, neverStarted.transportCode]).toEqual(["EABORT", "EABORT"]);
        expect(server.connectionsAccepted).toBe(connectionsBefore);
        expect(server.mails).toEqual([]);
    });
});

describe("SmtpMailDriver — what the mail server receives", () =>
{
    LocalSmtpServer.installTeardown();

    liveTest("the envelope names the sender and every recipient, bcc included, and no header names the bcc recipient", async () =>
    {
        const server = await LocalSmtpServer.start();
        const mail = TestOutgoingMails.of({
            from: { address: "sender@example.test", name: "Sender" },
            to: [{ address: "first@example.test", name: "First" }, { address: "second@example.test", name: null }],
            cc: [{ address: "copied@example.test", name: "Copied" }],
            bcc: [{ address: "hidden@example.test", name: "Hidden" }],
        });

        await LocalSmtpServer.sendAndClose(server.smtpDriver(), mail);

        const received = await onlyMailReceivedBy(server);

        expect(received.envelopeSender).toBe("sender@example.test");
        expect(received.envelopeRecipients).toEqual(["first@example.test", "second@example.test", "copied@example.test", "hidden@example.test"]);
        expect(LocalSmtpServer.headerFieldsNamed(received, "Bcc")).toEqual([]);
        expect(received.parsed.bcc).toBeUndefined();
        expect(received.source).not.toContain("hidden@example.test");
        expect(received.source).not.toContain("Hidden");
    });

    liveTest("a recipient the server refuses beside one it accepts is listed as refused in the receipt, the send resolves, and the mail reaches the accepted recipient alone", async () =>
    {
        const server = await LocalSmtpServer.start();

        server.refuseRecipient("gone@example.test");

        const receipt = await LocalSmtpServer.sendAndClose(server.smtpDriver(), TestOutgoingMails.of({
            to: [{ address: "kept@example.test", name: null }, { address: "gone@example.test", name: null }],
        }));

        expect(receipt).toEqual({ accepted: ["kept@example.test"], rejected: ["gone@example.test"], providerMessageId: null });
        expect((await onlyMailReceivedBy(server)).envelopeRecipients).toEqual(["kept@example.test"]);
    });

    liveTest("the headers carry the sender, the recipients, the reply-to addresses, the subject, the message id the call made and each custom header, each exactly once", async () =>
    {
        const server = await LocalSmtpServer.start();
        const mail = TestOutgoingMails.of({
            from: { address: "sender@example.test", name: "Sender" },
            to: [{ address: "first@example.test", name: "First" }, { address: "second@example.test", name: null }],
            cc: [{ address: "copied@example.test", name: null }],
            replyTo: [{ address: "replies@example.test", name: "Replies" }, { address: "support@example.test", name: null }],
            subject: "Your invoice",
            headers: [
                { name: "X-Campaign", value: "spring-2026" },
                { name: "List-Unsubscribe", value: "<https://app.example.test/unsubscribe/42>" },
            ],
        });

        await LocalSmtpServer.sendAndClose(server.smtpDriver(), mail);

        const received = await onlyMailReceivedBy(server);

        expect(received.parsed.from?.value).toEqual([{ address: "sender@example.test", name: "Sender" }]);
        expect(received.parsed.to).toEqual(expect.objectContaining({
            value: [{ address: "first@example.test", name: "First" }, { address: "second@example.test", name: "" }],
        }));
        expect(received.parsed.cc).toEqual(expect.objectContaining({ value: [{ address: "copied@example.test", name: "" }] }));
        expect(received.parsed.replyTo?.value).toEqual([
            { address: "replies@example.test", name: "Replies" },
            { address: "support@example.test", name: "" },
        ]);
        expect(received.parsed.subject).toBe("Your invoice");
        expect(received.parsed.messageId).toBe(mail.messageId);
        expect(received.headerFields.find((field) => field.name === "Message-ID")?.value).toBe(mail.messageId);
        expect(received.headerFields.find((field) => field.name === "X-Campaign")?.value).toBe("spring-2026");
        expect(received.headerFields.find((field) => field.name === "List-Unsubscribe")?.value).toBe("<https://app.example.test/unsubscribe/42>");

        for (const fieldName of ["From", "To", "Cc", "Reply-To", "Subject", "Message-ID", "Date", "X-Campaign", "List-Unsubscribe"])
        {
            expect([fieldName, LocalSmtpServer.headerFieldsNamed(received, fieldName).length]).toEqual([fieldName, 1]);
        }
    });

    liveTest("both bodies arrive as UTF-8 with accents, CJK, emoji and right-to-left script intact, each part stating its charset, and a non-ASCII subject, display name and header value written as UTF-8 encoded words", async () =>
    {
        const server = await LocalSmtpServer.start();
        const html = `<p>${MULTILINGUAL_TEXT}</p>`;
        const mail = TestOutgoingMails.of({
            from: { address: "sender@example.test", name: `Zoë ${"\u{1F642}"}` },
            subject: `Betreff: ${MULTILINGUAL_TEXT}`,
            text: MULTILINGUAL_TEXT,
            html: html,
            headers: [{ name: "X-Greeting", value: MULTILINGUAL_TEXT }],
        });

        await LocalSmtpServer.sendAndClose(server.smtpDriver(), mail);

        const received = await onlyMailReceivedBy(server);

        expect(received.parsed.text?.trimEnd()).toBe(MULTILINGUAL_TEXT);
        expect(received.parsed.html).toBe(html);
        expect(received.parsed.subject).toBe(`Betreff: ${MULTILINGUAL_TEXT}`);
        expect(received.parsed.from?.value).toEqual([{ address: "sender@example.test", name: "Zoë \u{1F642}" }]);
        expect(received.source).toContain("Content-Type: text/plain; charset=utf-8");
        expect(received.source).toContain("Content-Type: text/html; charset=utf-8");

        for (const fieldName of ["Subject", "From", "X-Greeting"])
        {
            expect([fieldName, received.headerFields.find((field) => field.name === fieldName)?.value]).toEqual([fieldName, expect.stringMatching(/=\?UTF-8\?/)]);
        }

        // The parser decodes the headers it knows, and leaves a custom header's value as it arrived.
        expect(decodedEncodedWords(received.headerFields.find((field) => field.name === "X-Greeting")?.value ?? "")).toBe(MULTILINGUAL_TEXT);

        // Nothing of the message is outside ASCII on the wire: every non-ASCII character was encoded.
        expect(/[^\x00-\x7F]/.test(received.source)).toBe(false);
    });

    liveTest("an attachment arrives with its name, media type, disposition and exact bytes, and an embedded image with its content id, marked inline beside the HTML that shows it", async () =>
    {
        const server = await LocalSmtpServer.start();
        const csvBytes = new TextEncoder().encode(`name,city\nZoë,Zürich\n${MULTILINGUAL_TEXT}\n`);
        const imageBytes = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff);
        const mail = TestOutgoingMails.of({
            html: "<p><img src=\"cid:logo@example.test\" alt=\"Logo\"></p>",
            attachments: [
                { name: "logo.png", mediaType: "image/png", content: imageBytes, contentId: "logo@example.test" },
                { name: `Bericht März ${"\u{1F642}"}.csv`, mediaType: "text/csv", content: csvBytes, contentId: null },
            ],
        });

        await LocalSmtpServer.sendAndClose(server.smtpDriver(), mail);

        const received = await onlyMailReceivedBy(server);
        const embedded = received.parsed.attachments.find((attachment) => attachment.filename === "logo.png");
        const attached = received.parsed.attachments.find((attachment) => attachment.contentType === "text/csv");

        expect(received.parsed.attachments).toHaveLength(2);
        expect(received.parsed.html).toContain("cid:logo@example.test");
        expect({
            cid: embedded?.cid,
            disposition: embedded?.contentDisposition,
            mediaType: embedded?.contentType,
            related: embedded?.related,
        }).toEqual({ cid: "logo@example.test", disposition: "inline", mediaType: "image/png", related: true });
        expect(Buffer.from(embedded?.content ?? []).equals(Buffer.from(imageBytes))).toBe(true);
        expect({
            filename: attached?.filename,
            disposition: attached?.contentDisposition,
            isRelated: attached?.related === true,
        }).toEqual({ filename: "Bericht März \u{1F642}.csv", disposition: "attachment", isRelated: false });
        expect(attached?.cid).toBeUndefined();
        expect(Buffer.from(attached?.content ?? []).equals(Buffer.from(csvBytes))).toBe(true);
    });

    // embed() takes any file, and the SMTP library marks a file with a
    // content id inline of its own accord only when it is an image.
    liveTest("an embedded file that is not an image is still marked inline under its content id, not listed as an attachment", async () =>
    {
        const server = await LocalSmtpServer.start();
        const fontBytes = Uint8Array.of(0x77, 0x4f, 0x46, 0x32, 0x00, 0x01);
        const mail = TestOutgoingMails.of({
            html: "<p><a href=\"cid:font@example.test\">The font</a></p>",
            attachments: [{ name: "brand.woff2", mediaType: "font/woff2", content: fontBytes, contentId: "font@example.test" }],
        });

        await LocalSmtpServer.sendAndClose(server.smtpDriver(), mail);

        const [embedded] = (await onlyMailReceivedBy(server)).parsed.attachments;

        expect({ cid: embedded?.cid, disposition: embedded?.contentDisposition, mediaType: embedded?.contentType })
            .toEqual({ cid: "font@example.test", disposition: "inline", mediaType: "font/woff2" });
        expect(Buffer.from(embedded?.content ?? []).equals(Buffer.from(fontBytes))).toBe(true);
    });

    liveTest("an attachment of several megabytes arrives byte for byte", async () =>
    {
        const server = await LocalSmtpServer.start();
        const largeBytes = randomBytes(LARGE_ATTACHMENT_BYTES);
        const mail = TestOutgoingMails.of({
            attachments: [{ name: "archive.bin", mediaType: "application/octet-stream", content: largeBytes, contentId: null }],
        });

        await LocalSmtpServer.sendAndClose(server.smtpDriver(), mail);

        const [attachment] = (await onlyMailReceivedBy(server)).parsed.attachments;

        expect(attachment?.content.byteLength).toBe(LARGE_ATTACHMENT_BYTES);
        expect(Buffer.from(attachment?.content ?? []).equals(Buffer.from(largeBytes))).toBe(true);
    }, 30_000);
});
