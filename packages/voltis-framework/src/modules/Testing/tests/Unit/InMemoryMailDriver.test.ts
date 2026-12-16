import { describe, expect, test } from "bun:test";

import { MailRejectedError } from "#voltis/modules/Mail/Errors/MailRejectedError";
import { MailTransportError } from "#voltis/modules/Mail/Errors/MailTransportError";
import { InMemoryMailDriver } from "#voltis/modules/Testing/Internal/Mail/InMemoryMailDriver";
import { TestOutgoingMails } from "#voltis/modules/Testing/Internal/Mail/TestOutgoingMails";

/**
 * What the in-memory mail driver offers beyond the mail driver contract,
 * which `Mail/tests/Unit/InMemoryMailDriverContract.test.ts` holds it to:
 * the mails and signals it records, the refusals a case schedules, and
 * the failure of one send.
 */

describe("InMemoryMailDriver — what a case observes", () =>
{
    test("every accepted mail is kept in the order it was handed over, with the abort signal it came with, or null when it came with none", async () =>
    {
        const driver = new InMemoryMailDriver("primary");
        const first = TestOutgoingMails.of();
        const second = TestOutgoingMails.of();
        const signal = new AbortController().signal;

        await driver.send(first);
        await driver.send(second, signal);

        expect(driver.sentMails).toEqual([first, second]);
        expect(driver.handOvers.map((handOver) => handOver.signal)).toEqual([null, signal]);
    });

    test("sentMails and handOvers are copies, so a case cannot change what the driver recorded", async () =>
    {
        const driver = new InMemoryMailDriver("primary");

        await driver.send(TestOutgoingMails.of());
        (driver.sentMails as unknown[]).length = 0;
        (driver.handOvers as unknown[]).length = 0;

        expect(driver.sentMails).toHaveLength(1);
        expect(driver.handOvers).toHaveLength(1);
    });

    test("close() is counted, and a closed driver still sends, since refusing a send after shutdown is the Mail module's own rule, not a driver's", async () =>
    {
        const driver = new InMemoryMailDriver("primary");

        await driver.close();
        await driver.close();
        await driver.send(TestOutgoingMails.of());

        expect(driver.timesClosed).toBe(2);
        expect(driver.sentMails).toHaveLength(1);
    });
});

describe("InMemoryMailDriver — refusals and failures a case schedules", () =>
{
    test("a refused recipient among others is reported in the receipt's rejected list, and the mail is still accepted for the rest", async () =>
    {
        const driver = new InMemoryMailDriver("primary");
        const mail = TestOutgoingMails.of({
            to: [{ address: "kept@example.test", name: null }, { address: "gone@example.test", name: null }],
            bcc: [{ address: "hidden@example.test", name: null }],
        });

        driver.refuseRecipient("gone@example.test");

        const receipt = await driver.send(mail);

        expect(receipt).toEqual({ accepted: ["kept@example.test", "hidden@example.test"], rejected: ["gone@example.test"], providerMessageId: null });
        expect(driver.sentMails).toEqual([mail]);
    });

    test("a mail whose every recipient is refused throws MailRejectedError naming the mailer, the refused addresses and code 550, and is not kept", async () =>
    {
        const driver = new InMemoryMailDriver("secondary");

        driver.refuseRecipient("recipient@example.test");

        const rejection = await driver.send(TestOutgoingMails.of()).then(
            () => null,
            (sendError: unknown) => sendError
        );

        expect(rejection).toBeInstanceOf(MailRejectedError);
        expect((rejection as MailRejectedError).mailerName).toBe("secondary");
        expect((rejection as MailRejectedError).rejectedAddresses).toEqual(["recipient@example.test"]);
        expect((rejection as MailRejectedError).responseCode).toBe(InMemoryMailDriver.REFUSED_RECIPIENT_RESPONSE_CODE);
        expect((rejection as MailRejectedError).isPermanent).toBe(true);
        expect(driver.sentMails).toEqual([]);
    });

    test("a recipient refused with a 4xx code makes the refusal temporary, as one with 5xx codes alone is permanent", async () =>
    {
        const driver = new InMemoryMailDriver("primary");
        const mail = TestOutgoingMails.of({
            to: [{ address: "greylisted@example.test", name: null }, { address: "missing@example.test", name: null }],
        });

        driver.refuseRecipient("greylisted@example.test", { responseCode: 451 });
        driver.refuseRecipient("missing@example.test");

        const temporary = await driver.send(mail).then(() => null, (sendError: unknown) => sendError);

        driver.refuseRecipient("greylisted@example.test", { responseCode: 553 });

        const permanent = await driver.send(mail).then(() => null, (sendError: unknown) => sendError);

        expect(temporary).toBeInstanceOf(MailRejectedError);
        expect((temporary as MailRejectedError).isPermanent).toBe(false);
        expect((temporary as MailRejectedError).responseCode).toBe(451);
        expect((permanent as MailRejectedError).isPermanent).toBe(true);
    });

    test("failNextSendWith() throws its error once, keeps nothing for that send, and the send after it is accepted", async () =>
    {
        const driver = new InMemoryMailDriver("primary");
        const transportFailure = new MailTransportError("primary", "ECONNECTION", "the scheduled failure");
        const failed = TestOutgoingMails.of();
        const accepted = TestOutgoingMails.of();

        driver.failNextSendWith(transportFailure);

        await expect(driver.send(failed)).rejects.toBe(transportFailure);
        await driver.send(accepted);

        expect(driver.sentMails).toEqual([accepted]);
    });

    test("a failure scheduled with a value that is not an error is thrown as it is, as a driver may throw anything", async () =>
    {
        const driver = new InMemoryMailDriver("primary");

        driver.failNextSendWith("a thrown string");

        await expect(driver.send(TestOutgoingMails.of())).rejects.toBe("a thrown string");
    });
});
