import { beforeAll, test } from "bun:test";

import type { SmtpMailerConfig } from "@voltis/modules/Mail/Config/MailConfig";
import { MailEncryption } from "@voltis/modules/Mail/Enums/MailEncryption";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import type { LocalSmtpServerOptions } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { runMailDriverContract } from "@voltis/modules/Testing/Internal/Mail/MailDriverContract";
import type { MailDriverUnderContract } from "@voltis/modules/Testing/Internal/Mail/MailDriverContract";
import { TestCertificate } from "@voltis/modules/Testing/Internal/Mail/TestCertificate";

/**
 * The SMTP driver held to the mail driver contract, against a mail server
 * on the machine: once as an application's default mailer builds it, a
 * connection per mail in plain text, and once over STARTTLS with pooled
 * connections. Each case has a server of its own, and what the driver
 * handed over is read from the mails that server received, by the message
 * id each arrived under.
 *
 * Runs only under the open gate (`bun run test:mail:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);

let certificate: TestCertificate;

/**
 * A driver sending to a server started for the case, with `serverOptions`
 * and the mailer's config from that server with `mailerOverrides` over
 * it. The driver trusts the certificate the server was started with, as
 * no app's driver can be told to.
 */
async function driverSendingToNewServer(
    serverOptions: LocalSmtpServerOptions,
    mailerOverrides: Partial<Omit<SmtpMailerConfig, "driver">> = {}
): Promise<MailDriverUnderContract>
{
    const server = await LocalSmtpServer.start(serverOptions);

    return {
        driver: server.smtpDriver(mailerOverrides),
        messageIdsHandedOver: async () => server.mails.map((received) => received.parsed.messageId ?? "(a mail with no message id)"),
    };
}

beforeAll(async () =>
{
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    certificate = await TestCertificate.create();
});

LocalSmtpServer.installTeardown();

runMailDriverContract({
    describeLabel: "SmtpMailDriver, a connection per mail in plain text",
    test: liveTest,
    createDriver: async () => await driverSendingToNewServer({}),
});

runMailDriverContract({
    describeLabel: "SmtpMailDriver, pooled connections over STARTTLS",
    test: liveTest,
    createDriver: async () => await driverSendingToNewServer(
        { encryption: MailEncryption.StartTls, certificate: certificate },
        { pool: true }
    ),
});
