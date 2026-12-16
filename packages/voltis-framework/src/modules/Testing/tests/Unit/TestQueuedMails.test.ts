import { describe, expect, test } from "bun:test";

import { QueuedMailPayload } from "#voltis/modules/Mail/Internal/QueuedMailPayload";
import { TestQueuedMails } from "#voltis/modules/Testing/Internal/Mail/TestQueuedMails";

/**
 * The stored mails the delivery suites hand the Mail module. Each must
 * be one the module's own reader accepts, or a case would fail on its
 * set-up and not on what it is about.
 */

describe("TestQueuedMails", () =>
{
    test("an inline mail is read back unchanged by the reader a queue worker uses", () =>
    {
        const stored = TestQueuedMails.inline();

        expect(QueuedMailPayload.read(stored)).toEqual(stored);
    });

    test("a mail class is stored under the key and name it is given, with its props, and is read back unchanged", () =>
    {
        const stored = TestQueuedMails.ofClass("modules/Greetings/Application/Mail/WelcomeMail.ts#WelcomeMail", "WelcomeMail", { name: "Ada" });

        expect(stored.mail).toEqual({
            kind: "class",
            classKey: "modules/Greetings/Application/Mail/WelcomeMail.ts#WelcomeMail",
            className: "WelcomeMail",
            props: { name: "Ada" },
        });
        expect(QueuedMailPayload.read(stored)).toEqual(stored);
    });

    test("an override replaces only the field it names, for a mail class too", () =>
    {
        const inline = TestQueuedMails.inline({ mailer: "secondary" });
        const ofClass = TestQueuedMails.ofClass("a.ts#A", "A", {}, { cc: [{ address: "copied@example.test", name: null }] });

        expect(inline.mailer).toBe("secondary");
        expect(inline.messageId).toBe(TestQueuedMails.MESSAGE_ID);
        expect(ofClass.cc).toEqual([{ address: "copied@example.test", name: null }]);
        expect(ofClass.to).toEqual([{ address: "ada@example.test", name: null }]);
    });
});
