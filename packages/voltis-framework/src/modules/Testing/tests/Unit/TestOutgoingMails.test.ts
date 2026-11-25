import { describe, expect, test } from "bun:test";

import { TestOutgoingMails } from "@voltis/modules/Testing/Internal/Mail/TestOutgoingMails";

/**
 * The mails the driver suites hand a driver directly. Every message id is
 * its own, so two mails a case sends are never taken for one by a check
 * of what a driver handed over.
 */

describe("TestOutgoingMails — the mails a driver test sends", () =>
{
    test("each mail has a message id of its own, in angle brackets on the test domain", () =>
    {
        const messageIds = [TestOutgoingMails.of(), TestOutgoingMails.of(), TestOutgoingMails.of()].map((mail) => mail.messageId);

        expect(new Set(messageIds).size).toBe(3);
        expect(messageIds.every((messageId) => /^<[0-9a-f-]{36}@example\.test>$/.test(messageId))).toBe(true);
    });

    test("an override replaces only the field it names", () =>
    {
        const mail = TestOutgoingMails.of({ subject: "Changed", cc: [{ address: "copied@example.test", name: null }] });

        expect(mail.subject).toBe("Changed");
        expect(mail.cc).toEqual([{ address: "copied@example.test", name: null }]);
        expect(mail.to).toEqual([{ address: "recipient@example.test", name: null }]);
        expect(mail.text).toBe("The text body of a test mail.");
    });

    test("an attachment carries the bytes it was asked for, and an embedded image its content id", () =>
    {
        const attachment = TestOutgoingMails.attachment("large.bin", 300);
        const image = TestOutgoingMails.embeddedImage("logo@example.test");

        expect(attachment.content.byteLength).toBe(300);
        expect(attachment.content[299]).toBe(299 % 256);
        expect(attachment.contentId).toBeNull();
        expect(image.contentId).toBe("logo@example.test");
        expect(image.mediaType).toBe("image/png");
    });
});
