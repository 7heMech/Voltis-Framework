import { describe, expect } from "bun:test";

import type { MailDriver } from "@voltis/modules/Mail/Drivers/Contracts/MailDriver";
import type { ContractTestFunction } from "@voltis/modules/Testing/Internal/Database/DriverConnectionContract";
import { TestOutgoingMails } from "@voltis/modules/Testing/Internal/Mail/TestOutgoingMails";

/** A driver built for one case, with a way to read what it handed over. */
export type MailDriverUnderContract = {
    readonly driver: MailDriver;

    /**
     * The message ids of the mails the driver handed over so far, in the
     * order it handed them, read from where it hands them: its own
     * memory, the log, or the mail server.
     */
    messageIdsHandedOver(): Promise<readonly string[]>;
};

export type MailDriverContractContext = {
    /** Names the driver under contract in the describe block. */
    readonly describeLabel: string;

    /** The plain `test` for a run with no server, or a gated one for a live run. */
    readonly test: ContractTestFunction;

    /** A driver that has sent nothing yet. Each case closes the driver it was given. */
    createDriver(): Promise<MailDriverUnderContract>;
};

/**
 * Holds a mail driver to what the Mail module needs of one, case by
 * case, so the in-memory driver the module's own tests run on is held to
 * the same cases as the drivers it stands in for. A driver's suite calls
 * it with a `test` of its own: the plain one for a driver that needs no
 * server, and a gated one for a driver run against a mail server in the
 * live tier.
 *
 * It pins the receipt a send resolves with, since the module reports
 * what was accepted and warns of what was refused from it, and that a
 * mail is handed over exactly once, under the message id the module made.
 */
export function runMailDriverContract(context: MailDriverContractContext): void
{
    const { test } = context;

    describe(`${context.describeLabel} — the mail driver contract`, () =>
    {
        test("a mail to one recipient resolves with that recipient accepted and none refused, and is handed over once, under its own message id", async () =>
        {
            const { driver, messageIdsHandedOver } = await context.createDriver();
            const mail = TestOutgoingMails.of();

            try
            {
                const receipt = await driver.send(mail);

                expect(receipt.accepted).toEqual(["recipient@example.test"]);
                expect(receipt.rejected).toEqual([]);
                expect(await messageIdsHandedOver()).toEqual([mail.messageId]);
            }
            finally
            {
                await driver.close();
            }
        });

        test("every recipient in to, cc and bcc is accepted, and the mail is still handed over once", async () =>
        {
            const { driver, messageIdsHandedOver } = await context.createDriver();
            const mail = TestOutgoingMails.of({
                to: [{ address: "first@example.test", name: "First" }, { address: "second@example.test", name: null }],
                cc: [{ address: "copied@example.test", name: null }],
                bcc: [{ address: "hidden@example.test", name: null }],
            });

            try
            {
                const receipt = await driver.send(mail);

                expect([...receipt.accepted].sort()).toEqual([
                    "copied@example.test",
                    "first@example.test",
                    "hidden@example.test",
                    "second@example.test",
                ]);
                expect(receipt.rejected).toEqual([]);
                expect(await messageIdsHandedOver()).toEqual([mail.messageId]);
            }
            finally
            {
                await driver.close();
            }
        });

        test("a mail with an HTML body alone, one with both bodies, and one carrying an attachment and an embedded image are each handed over, in the order they were sent", async () =>
        {
            const { driver, messageIdsHandedOver } = await context.createDriver();
            const htmlOnly = TestOutgoingMails.of({ html: "<p>Only HTML</p>", text: null });
            const bothBodies = TestOutgoingMails.of({ html: "<p>Both</p>", text: "Both" });
            const withFiles = TestOutgoingMails.of({
                html: "<p><img src=\"cid:logo@example.test\" alt=\"\"></p>",
                attachments: [TestOutgoingMails.embeddedImage("logo@example.test"), TestOutgoingMails.attachment("report.bin")],
            });

            try
            {
                for (const mail of [htmlOnly, bothBodies, withFiles])
                {
                    await driver.send(mail);
                }

                expect(await messageIdsHandedOver()).toEqual([htmlOnly.messageId, bothBodies.messageId, withFiles.messageId]);
            }
            finally
            {
                await driver.close();
            }
        });

        test("close() resolves when the driver has sent nothing, and again when it is called a second time, as an application's shutdown may", async () =>
        {
            const { driver, messageIdsHandedOver } = await context.createDriver();

            await driver.close();
            await driver.close();

            expect(await messageIdsHandedOver()).toEqual([]);
        });
    });
}
