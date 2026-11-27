import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { LogMailDriver } from "@voltis/modules/Mail/Drivers/Log/LogMailDriver";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { flushTestLogger, installCapturingLogger, recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { MailTestWiring } from "@voltis/modules/Testing/Internal/Mail/MailTestWiring";
import { TestOutgoingMails } from "@voltis/modules/Testing/Internal/Mail/TestOutgoingMails";

/**
 * The driver a fresh app sends through: it writes each mail to the log
 * and sends nothing, so a developer reads a mail, and follows a link in
 * it, without a mail server. It writes both bodies whole, since the
 * bodies are what a developer wants to read; it names a file and never
 * writes its bytes; and it writes nothing of the app's config, so a mail
 * server's password can never reach the log through it.
 */

/** A password no log record may ever hold. */
const PASSWORD: string = "s3cret-pass-never-logged";

/** Bytes of a file, as text no log record may ever hold. */
const FILE_CONTENT: string = "CONFIDENTIAL-REPORT-BODY";

let capture: { readonly transport: CapturingTransport; readonly restore: () => void };

/** The records the `Mail` channel has written, once the logger has flushed. */
async function mailRecords(): Promise<readonly LogRecord[]>
{
    return await recordsCapturedOnChannel(capture.transport, "Mail");
}

/** The one record a send wrote, failing loud when there is none or more than one. */
async function onlyMailRecord(): Promise<LogRecord>
{
    const records = await mailRecords();
    const [onlyRecord] = records;

    if (onlyRecord === undefined || records.length !== 1)
    {
        throw new Error(`Expected one record on the Mail channel, and found ${records.length}.`);
    }

    return onlyRecord;
}

beforeEach(() =>
{
    capture = installCapturingLogger();
});

afterEach(() =>
{
    capture.restore();
});

describe("LogMailDriver — what it writes for a mail", () =>
{
    test("one info record on the Mail channel, saying which mailer wrote it and that nothing was sent", async () =>
    {
        await new LogMailDriver("primary").send(TestOutgoingMails.of());

        const record = await onlyMailRecord();

        expect(record.level).toBe(LogLevel.INFO);
        expect(record.message).toBe("The 'primary' mailer wrote a mail to the log, and sent nothing: its driver is 'log'.");
    });

    test("the record holds the whole mail: its id, sender, every recipient list, subject, headers and both bodies", async () =>
    {
        const mail = TestOutgoingMails.of({
            from: { address: "sender@example.test", name: "Sender" },
            to: [{ address: "ada@example.test", name: "Ada Lovelace" }, { address: "second@example.test", name: null }],
            cc: [{ address: "copied@example.test", name: null }],
            bcc: [{ address: "hidden@example.test", name: "Hidden" }],
            replyTo: [{ address: "replies@example.test", name: null }],
            subject: "Welcome",
            headers: [{ name: "X-Campaign", value: "spring" }, { name: "List-Unsubscribe", value: "<https://app.example.test/leave>" }],
            text: "Follow https://app.example.test/verify?signature=abc123",
            html: "<p><a href=\"https://app.example.test/verify?signature=abc123\">Verify</a></p>",
        });

        await new LogMailDriver("primary").send(mail);

        expect((await onlyMailRecord()).context).toEqual({
            messageId: mail.messageId,
            from: "Sender <sender@example.test>",
            to: ["Ada Lovelace <ada@example.test>", "second@example.test"],
            cc: ["copied@example.test"],
            bcc: ["Hidden <hidden@example.test>"],
            replyTo: ["replies@example.test"],
            subject: "Welcome",
            headers: ["X-Campaign: spring", "List-Unsubscribe: <https://app.example.test/leave>"],
            text: "Follow https://app.example.test/verify?signature=abc123",
            html: "<p><a href=\"https://app.example.test/verify?signature=abc123\">Verify</a></p>",
            attachments: [],
        });
    });

    test("a mail with one body writes null for the other, never an empty string", async () =>
    {
        const driver = new LogMailDriver("primary");

        await driver.send(TestOutgoingMails.of({ html: null, text: "Text alone" }));
        await driver.send(TestOutgoingMails.of({ html: "<p>HTML alone</p>", text: null }));

        const records = await mailRecords();

        expect(records.map((record) => [record.context["text"], record.context["html"]])).toEqual([
            ["Text alone", null],
            [null, "<p>HTML alone</p>"],
        ]);
    });

    test("a file is named, with its type and size, and an embedded one with its content id; its bytes are never written", async () =>
    {
        const mail = TestOutgoingMails.of({
            attachments: [
                { name: "logo.png", mediaType: "image/png", content: Uint8Array.of(1, 2, 3), contentId: "logo@example.test" },
                { name: "report.txt", mediaType: "text/plain", content: new TextEncoder().encode(FILE_CONTENT), contentId: null },
                { name: "empty.bin", mediaType: "application/octet-stream", content: new Uint8Array(0), contentId: null },
            ],
        });

        await new LogMailDriver("primary").send(mail);

        const record = await onlyMailRecord();

        expect(record.context["attachments"]).toEqual([
            "logo.png (image/png, 3 bytes, embedded as cid:logo@example.test)",
            `report.txt (text/plain, ${FILE_CONTENT.length} bytes)`,
            "empty.bin (application/octet-stream, 0 bytes)",
        ]);
        expect(JSON.stringify(record.context)).not.toContain(FILE_CONTENT);
    });

    test("text outside ASCII is written as it was given: an emoji subject and a name with an accent", async () =>
    {
        await new LogMailDriver("primary").send(TestOutgoingMails.of({
            subject: "Gr\u00FC\u00DFe \u{1F642}",
            to: [{ address: "zo\u00EB@example.test", name: "Zo\u00EB" }],
        }));

        const record = await onlyMailRecord();

        expect(record.context["subject"]).toBe("Gr\u00FC\u00DFe \u{1F642}");
        expect(record.context["to"]).toEqual(["Zo\u00EB <zo\u00EB@example.test>"]);
    });

    test("each mail is its own record, in the order the mails were sent", async () =>
    {
        const driver = new LogMailDriver("primary");
        const first = TestOutgoingMails.of({ subject: "first" });
        const second = TestOutgoingMails.of({ subject: "second" });

        await driver.send(first);
        await driver.send(second);

        expect((await mailRecords()).map((record) => record.context["messageId"])).toEqual([first.messageId, second.messageId]);
    });
});

describe("LogMailDriver — what a send resolves with", () =>
{
    test("every recipient in to, cc and bcc is reported accepted, in that order, none refused, with no id from a provider", async () =>
    {
        const receipt = await new LogMailDriver("primary").send(TestOutgoingMails.of({
            to: [{ address: "first@example.test", name: null }],
            cc: [{ address: "copied@example.test", name: null }],
            bcc: [{ address: "hidden@example.test", name: null }],
            replyTo: [{ address: "replies@example.test", name: null }],
        }));

        expect(receipt).toEqual({
            accepted: ["first@example.test", "copied@example.test", "hidden@example.test"],
            rejected: [],
            providerMessageId: null,
        });
    });

    test("close() holds nothing to release, so a send after it still writes its record", async () =>
    {
        const driver = new LogMailDriver("primary");

        await driver.close();
        await driver.send(TestOutgoingMails.of());

        expect(await mailRecords()).toHaveLength(1);
    });
});

describe("LogMailDriver — nothing of the config reaches the log", () =>
{
    test("a mail sent through the log mailer of a config that also holds an SMTP login writes no part of that login", async () =>
    {
        const wiring = await MailTestWiring.create({
            replacesDrivers: false,
            mail: {
                default: "log",
                mailers: {
                    log: { driver: "log" },
                    smtp: { driver: "smtp", host: "smtp.example.test", username: "mailer-login-name", password: PASSWORD },
                },
            },
        });

        await wiring.manager.to("ada@example.test").send({ subject: "Through the log", text: "body" });
        await flushTestLogger();

        const everythingLogged = JSON.stringify(capture.transport.records().map((record) => [record.message, record.context, record.extra]));

        expect(await mailRecords()).toHaveLength(1);
        expect(everythingLogged).not.toContain(PASSWORD);
        expect(everythingLogged).not.toContain("mailer-login-name");
        expect(everythingLogged).not.toContain("smtp.example.test");
    });
});
