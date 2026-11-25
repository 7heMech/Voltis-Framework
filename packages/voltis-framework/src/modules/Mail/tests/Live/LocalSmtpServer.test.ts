import { beforeAll, describe, expect, test } from "bun:test";

import { Duration } from "@voltis/modules/DateTime/Duration";
import type { SmtpMailerConfig } from "@voltis/modules/Mail/Config/MailConfig";
import { SmtpMailDriver } from "@voltis/modules/Mail/Drivers/Smtp/SmtpMailDriver";
import { MailEncryption } from "@voltis/modules/Mail/Enums/MailEncryption";
import { MailRejectedError } from "@voltis/modules/Mail/Errors/MailRejectedError";
import { MailTransportError } from "@voltis/modules/Mail/Errors/MailTransportError";
import { MailSettings } from "@voltis/modules/Mail/MailSettings";
import type { SmtpMailerSettings } from "@voltis/modules/Mail/Types/MailerSettings";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { TestCertificate } from "@voltis/modules/Testing/Internal/Mail/TestCertificate";
import { TestOutgoingMails } from "@voltis/modules/Testing/Internal/Mail/TestOutgoingMails";

/**
 * The local mail server every SMTP test sends to: what it records of a
 * mail, each encryption mode, its login, and each refusal or stall a case
 * can tell it to give, as the framework's own SMTP driver meets them.
 *
 * Runs only under the open gate (`bun run test:mail:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);

const LOGIN = { username: "mailer", password: "local-test-password" } as const;

let certificate: TestCertificate;

/**
 * The SMTP driver as the module builds it for a mailer with `mailerConfig`,
 * trusting the run's certificate, as no app's driver can be told to.
 */
function driverFor(mailerConfig: SmtpMailerConfig): SmtpMailDriver
{
    const settings = MailSettings.fromConfig({ default: "local", mailers: { local: mailerConfig } }, null).mailers.get("local");

    if (settings?.driver !== "smtp")
    {
        throw new Error("The local mailer's settings were not read as an SMTP mailer's.");
    }

    return new SmtpMailDriver("local", settings as SmtpMailerSettings, { trustedCertificateAuthorities: [certificate.certificatePem] });
}

/** What `work` threw, or `null` when it resolved. */
async function failureOf(work: Promise<unknown>): Promise<unknown>
{
    return await work.then(() => null, (failure: unknown) => failure);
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
        const driver = driverFor(server.mailerConfig());
        const mail = TestOutgoingMails.of({
            subject: "Grüße \u{1F642}",
            to: [{ address: "to@example.test", name: "To" }],
            bcc: [{ address: "hidden@example.test", name: null }],
            html: "<p><img src=\"cid:logo@example.test\" alt=\"\"></p>",
            attachments: [TestOutgoingMails.embeddedImage("logo@example.test")],
        });

        try
        {
            await driver.send(mail);
        }
        finally
        {
            await driver.close();
        }

        const [received] = await server.waitForMails(1);

        expect(received?.envelopeSender).toBe("sender@example.test");
        expect(received?.envelopeRecipients).toEqual(["to@example.test", "hidden@example.test"]);
        expect(received?.loggedInAs).toBeNull();
        expect(received?.parsed.messageId).toBe(mail.messageId);
        expect(received?.parsed.subject).toBe("Grüße \u{1F642}");
        expect(received?.parsed.bcc).toBeUndefined();
        // The cid: link is left as it was sent, so a case can read what the email itself carries.
        expect(received?.parsed.html).toContain("cid:logo@example.test");
        expect(received?.parsed.attachments.map((attachment) => attachment.cid)).toEqual(["logo@example.test"]);
        expect(received?.source).toContain(`Message-ID: ${mail.messageId}`);
    });

    liveTest("waitForMails() resolves with every mail once the count has arrived, and fails saying how many arrived when they have not", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = driverFor(server.mailerConfig());

        try
        {
            await driver.send(TestOutgoingMails.of());
        }
        finally
        {
            await driver.close();
        }

        expect(await server.waitForMails(1, 1_000)).toHaveLength(1);
        await expect(server.waitForMails(2, 200)).rejects.toThrow(`received 1 of the 2 mails waited for within 200ms`);
    });

    liveTest("a server that needs encryption refuses to start without a certificate, naming TestCertificate", async () =>
    {
        await expect(LocalSmtpServer.start({ encryption: MailEncryption.StartTls }))
            .rejects.toThrow("needs a certificate: pass one made by TestCertificate.create()");
    });

    liveTest("a stopped server's port is no longer read, and stopping it again is harmless", async () =>
    {
        const server = await LocalSmtpServer.start();

        await server.stop();
        await server.stop();

        expect(() => server.port).toThrow("The local SMTP server is not listening.");
    });
});

describe("LocalSmtpServer — encryption and login", () =>
{
    LocalSmtpServer.installTeardown();

    liveTest("with 'starttls' and with 'tls', a driver that trusts the run's certificate sends, and the server records the mail", async () =>
    {
        for (const encryption of [MailEncryption.StartTls, MailEncryption.Tls])
        {
            const server = await LocalSmtpServer.start({ encryption: encryption, certificate: certificate });
            const driver = driverFor(server.mailerConfig());

            try
            {
                await driver.send(TestOutgoingMails.of({ subject: `over ${encryption}` }));
            }
            finally
            {
                await driver.close();
            }

            expect((await server.waitForMails(1)).map((received) => received.parsed.subject)).toEqual([`over ${encryption}`]);
        }
    });

    liveTest("a server with 'none' offers no STARTTLS, so a driver that requires it is refused and nothing is sent", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = driverFor(server.mailerConfig({ encryption: MailEncryption.StartTls }));

        try
        {
            expect(await failureOf(driver.send(TestOutgoingMails.of()))).toBeInstanceOf(MailTransportError);
        }
        finally
        {
            await driver.close();
        }

        expect(server.mails).toEqual([]);
    });

    liveTest("with a login, the right username and password are recorded on the mail, and a wrong password is refused with nothing sent", async () =>
    {
        const server = await LocalSmtpServer.start({ encryption: MailEncryption.StartTls, certificate: certificate, login: LOGIN });
        const goodDriver = driverFor(server.mailerConfig());
        const badDriver = driverFor(server.mailerConfig({ password: "not-the-password" }));

        try
        {
            await goodDriver.send(TestOutgoingMails.of());
            expect(await failureOf(badDriver.send(TestOutgoingMails.of()))).toBeInstanceOf(MailTransportError);
        }
        finally
        {
            await goodDriver.close();
            await badDriver.close();
        }

        expect(server.mails.map((received) => received.loggedInAs)).toEqual([LOGIN.username]);
    });
});

describe("LocalSmtpServer — the refusals and stalls a case schedules", () =>
{
    LocalSmtpServer.installTeardown();

    liveTest("a refused recipient beside an accepted one is in the receipt's rejected list and absent from the envelope the server kept", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = driverFor(server.mailerConfig());

        server.refuseRecipient("gone@example.test");

        try
        {
            const receipt = await driver.send(TestOutgoingMails.of({
                to: [{ address: "kept@example.test", name: null }, { address: "gone@example.test", name: null }],
            }));

            expect(receipt.accepted).toEqual(["kept@example.test"]);
            expect(receipt.rejected).toEqual(["gone@example.test"]);
        }
        finally
        {
            await driver.close();
        }

        expect((await server.waitForMails(1))[0]?.envelopeRecipients).toEqual(["kept@example.test"]);
    });

    liveTest("a mail whose only recipient is refused throws MailRejectedError with the server's 550, and nothing is kept", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = driverFor(server.mailerConfig());

        server.refuseRecipient("recipient@example.test");

        try
        {
            const rejection = await failureOf(driver.send(TestOutgoingMails.of()));

            expect(rejection).toBeInstanceOf(MailRejectedError);
            expect((rejection as MailRejectedError).responseCode).toBe(550);
        }
        finally
        {
            await driver.close();
        }

        expect(server.mails).toEqual([]);
    });

    liveTest("a recipient refused with a times limit is refused that many times with its code, then accepted, as a greylisting server accepts a retry", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = driverFor(server.mailerConfig());

        server.refuseRecipient("recipient@example.test", { responseCode: 451, times: 1 });

        try
        {
            const firstTry = await failureOf(driver.send(TestOutgoingMails.of({ subject: "first try" })));

            expect(firstTry).toBeInstanceOf(MailRejectedError);
            expect((firstTry as MailRejectedError).responseCode).toBe(451);
            await driver.send(TestOutgoingMails.of({ subject: "second try" }));
        }
        finally
        {
            await driver.close();
        }

        expect((await server.waitForMails(1)).map((received) => received.parsed.subject)).toEqual(["second try"]);
    });

    liveTest("refuseNextMessage() refuses one message after its data with 554, as MailRejectedError, and the next is accepted", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = driverFor(server.mailerConfig());
        const refused = TestOutgoingMails.of({ subject: "refused" });
        const accepted = TestOutgoingMails.of({ subject: "accepted" });

        server.refuseNextMessage();

        try
        {
            const rejection = await failureOf(driver.send(refused));

            expect(rejection).toBeInstanceOf(MailRejectedError);
            expect((rejection as MailRejectedError).responseCode).toBe(554);
            await driver.send(accepted);
        }
        finally
        {
            await driver.close();
        }

        expect((await server.waitForMails(1)).map((received) => received.parsed.subject)).toEqual(["accepted"]);
    });

    liveTest("refuseNextConnection() refuses one connection at its greeting, as MailTransportError, and counts it among the connections accepted", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = driverFor(server.mailerConfig());

        server.refuseNextConnection();

        try
        {
            expect(await failureOf(driver.send(TestOutgoingMails.of()))).toBeInstanceOf(MailTransportError);
            await driver.send(TestOutgoingMails.of());
        }
        finally
        {
            await driver.close();
        }

        expect(server.connectionsAccepted).toBe(2);
        expect(await server.waitForMails(1)).toHaveLength(1);
    });

    liveTest("a greeting slower than the driver's greeting timeout fails the send as MailTransportError", async () =>
    {
        const server = await LocalSmtpServer.start({ greetingDelayMs: 1_000 });
        const settings = MailSettings.fromConfig(
            { default: "local", mailers: { local: { ...server.mailerConfig(), greetingTimeout: Duration.ofMilliseconds(200) } } },
            null
        ).mailers.get("local") as SmtpMailerSettings;
        const driver = new SmtpMailDriver("local", settings);

        try
        {
            expect(await failureOf(driver.send(TestOutgoingMails.of()))).toBeInstanceOf(MailTransportError);
        }
        finally
        {
            await driver.close();
        }

        expect(server.mails).toEqual([]);
    });

    liveTest("a message left unanswered keeps the send waiting until the server stops, which answers it with a failure at once", async () =>
    {
        const server = await LocalSmtpServer.start();
        const driver = driverFor(server.mailerConfig());

        server.leaveNextMessageUnanswered();

        try
        {
            const sending = failureOf(driver.send(TestOutgoingMails.of()));

            expect(await Promise.race([sending.then(() => "settled"), Bun.sleep(300).then(() => "still waiting")])).toBe("still waiting");

            const stoppedAt = performance.now();

            await server.stop();

            expect(await sending).toBeInstanceOf(MailRejectedError);
            expect(performance.now() - stoppedAt).toBeLessThan(LocalSmtpServer.STOP_TIMEOUT_MS);
        }
        finally
        {
            await driver.close();
        }

        expect(server.mails).toEqual([]);
    });
});
