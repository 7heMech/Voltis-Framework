import { describe, expect, test } from "bun:test";

import { SmtpMailDriver } from "@voltis/modules/Mail/Drivers/Smtp/SmtpMailDriver";
import { MailRejectedError } from "@voltis/modules/Mail/Errors/MailRejectedError";
import { MailSettings } from "@voltis/modules/Mail/MailSettings";
import type { SmtpMailerSettings } from "@voltis/modules/Mail/Types/MailerSettings";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LocalSmtpServer } from "@voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { TestOutgoingMails } from "@voltis/modules/Testing/Internal/Mail/TestOutgoingMails";

/**
 * The SMTP driver against a real mail server on the machine: how it
 * judges whether a server's refusal is permanent or temporary.
 *
 * Runs only under the open gate (`bun run test:mail:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);

/** The SMTP driver as the module builds it for a mailer sending to `server`. */
function driverFor(server: LocalSmtpServer): SmtpMailDriver
{
    const settings = MailSettings.fromConfig({ default: "local", mailers: { local: server.mailerConfig() } }, null).mailers.get("local");

    return new SmtpMailDriver("local", settings as SmtpMailerSettings);
}

/** What sending one mail to `recipients` threw, the server set up by `refuse` first. */
async function refusalOf(recipients: readonly string[], refuse: (server: LocalSmtpServer) => void): Promise<MailRejectedError>
{
    const server = await LocalSmtpServer.start();
    const driver = driverFor(server);

    refuse(server);

    try
    {
        const failure = await driver.send(TestOutgoingMails.of({ to: recipients.map((address) => ({ address: address, name: null })) })).then(
            () => null,
            (sendError: unknown) => sendError
        );

        if ((failure instanceof MailRejectedError) === false)
        {
            throw new Error(`Expected a MailRejectedError, and the send gave ${String(failure)}.`);
        }

        return failure;
    }
    finally
    {
        await driver.close();
    }
}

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
});
