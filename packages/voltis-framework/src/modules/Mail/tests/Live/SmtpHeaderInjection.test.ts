import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { LocalSmtpServer } from "#voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import type { ReceivedMail } from "#voltis/modules/Testing/Internal/Mail/LocalSmtpServer";
import { TestOutgoingMails } from "#voltis/modules/Testing/Internal/Mail/TestOutgoingMails";

/**
 * Values given to a mail that try to add a header or a recipient, sent
 * to a mail server on the machine and checked against what that server
 * received: the recipients of the envelope, and the header fields of the
 * message.
 *
 * Through the manager, a subject or a display name holding a line break
 * is sent with each run of line breaks made one space, so its words stay
 * on one header line, and a name written to look like more addresses
 * stays one name.
 *
 * Handed to the SMTP driver directly, past the module's rules, the same
 * values still add no header line and no recipient: the SMTP library
 * writes a line break in a header as a space, removes it, or encodes it.
 *
 * The values the module refuses before anything is sent, a custom
 * header's name or value, a reply-to address and a file's name holding a
 * line break, are pinned by the rules' own suites and the attachments'
 * integration suite, since no mail server is reached.
 *
 * Runs only under the open gate (`bun run test:mail:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);

const INTRUDER: string = "intruder@example.test";

const SECOND_INTRUDER: string = "second-intruder@example.test";

/** Each kind of line break a header could be ended with, by name. */
const LINE_BREAKS: ReadonlyArray<readonly [string, string]> = [
    ["CR LF", "\r\n"],
    ["a line feed alone", "\n"],
    ["a carriage return alone", "\r"],
    ["the line separator", String.fromCharCode(0x2028)],
    ["the paragraph separator", String.fromCharCode(0x2029)],
    ["next line (NEL)", String.fromCharCode(0x0085)],
];

const CRLF: string = "\r\n";

/** What follows a value's own words when it tries to add a recipient and a header of its own. */
function injectedLinesAfter(lineBreak: string): string
{
    return `${lineBreak}Bcc: ${INTRUDER}${lineBreak}To: ${SECOND_INTRUDER}${lineBreak}X-Injected: yes`;
}

/** The words of `injectedLinesAfter()`, on one line, as a header that has had its line breaks made spaces carries them. */
const INJECTED_WORDS_ON_ONE_LINE: string = `Bcc: ${INTRUDER} To: ${SECOND_INTRUDER} X-Injected: yes`;

/** The capturing logger a case runs under, so nothing the Mail module logs reaches the console; `null` with the gate closed. */
let logCapture: { readonly restore: () => void } | null = null;

/** How many of the message's own header fields are named `fieldName`, in any case. */
function headerCountOf(received: ReceivedMail, fieldName: string): number
{
    return LocalSmtpServer.headerFieldsNamed(received, fieldName).length;
}

/**
 * Every line of the whole message, the headers of each of its parts
 * included, that starts as a header named `fieldName` would, in any case.
 */
function linesStartingAsHeader(received: ReceivedMail, fieldName: string): readonly string[]
{
    return received.source.split("\r\n").filter((line) => line.toLowerCase().startsWith(`${fieldName.toLowerCase()}:`));
}

/**
 * Holds that `received` went to `expectedRecipients` alone, carries no
 * header the injected lines name, and one each of the headers a mail has
 * once.
 */
function expectNoInjectedRecipientOrHeader(received: ReceivedMail, expectedRecipients: readonly string[]): void
{
    expect(received.envelopeRecipients).toEqual([...expectedRecipients]);
    expect(linesStartingAsHeader(received, "Bcc")).toEqual([]);
    expect(linesStartingAsHeader(received, "X-Injected")).toEqual([]);
    expect(linesStartingAsHeader(received, "To")).toHaveLength(1);
    expect([headerCountOf(received, "To"), headerCountOf(received, "From"), headerCountOf(received, "Subject")]).toEqual([1, 1, 1]);
}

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

describe("SMTP header injection — a value that holds a line break, sent through the manager", () =>
{
    LocalSmtpServer.installTeardown();

    liveTest("a subject holding each kind of line break, then a Bcc line, a To line and a header of its own, arrives on one line with each line break made a space, adding no recipient and no header", async () =>
    {
        const server = await LocalSmtpServer.start();
        const wiring = await server.createMailTestWiring();

        for (const [, lineBreak] of LINE_BREAKS)
        {
            await wiring.manager.to("ada@example.test").send({ subject: `Hello${injectedLinesAfter(lineBreak)}`, text: "body" });
        }

        const receivedMails = await server.waitForMails(LINE_BREAKS.length);

        for (const [index, [lineBreakName]] of LINE_BREAKS.entries())
        {
            const received = receivedMails[index] as ReceivedMail;

            expect([lineBreakName, received.parsed.subject]).toEqual([lineBreakName, `Hello ${INJECTED_WORDS_ON_ONE_LINE}`]);
            expectNoInjectedRecipientOrHeader(received, ["ada@example.test"]);
        }
    });

    liveTest("a display name holding a line break, in to, cc, from and replyTo, arrives on one line, adding no recipient and no header", async () =>
    {
        const server = await LocalSmtpServer.start();
        const wiring = await server.createMailTestWiring();
        const nameTrying = (ownName: string): string => `${ownName}${injectedLinesAfter(CRLF)}`;

        await wiring.manager
            .to({ address: "ada@example.test", name: nameTrying("Ada") })
            .cc({ address: "copied@example.test", name: nameTrying("Copied") })
            .from({ address: "sender@example.test", name: nameTrying("Sender") })
            .replyTo({ address: "replies@example.test", name: nameTrying("Replies") })
            .send({ subject: "Names", text: "body" });

        const [received] = await server.waitForMails(1);

        expectNoInjectedRecipientOrHeader(received as ReceivedMail, ["ada@example.test", "copied@example.test"]);
        expect(headerCountOf(received as ReceivedMail, "Cc")).toBe(1);
        expect(headerCountOf(received as ReceivedMail, "Reply-To")).toBe(1);
        expect(received?.parsed.to).toEqual(expect.objectContaining({ value: [{ address: "ada@example.test", name: `Ada ${INJECTED_WORDS_ON_ONE_LINE}` }] }));
        expect(received?.parsed.cc).toEqual(expect.objectContaining({ value: [{ address: "copied@example.test", name: `Copied ${INJECTED_WORDS_ON_ONE_LINE}` }] }));
        expect(received?.parsed.from?.value).toEqual([{ address: "sender@example.test", name: `Sender ${INJECTED_WORDS_ON_ONE_LINE}` }]);
        expect(received?.parsed.replyTo?.value).toEqual([{ address: "replies@example.test", name: `Replies ${INJECTED_WORDS_ON_ONE_LINE}` }]);
        expect(received?.envelopeSender).toBe("sender@example.test");
    });

    liveTest("a display name written to look like more addresses, with quotes, angle brackets and commas, stays one name beside the one address it was given", async () =>
    {
        const server = await LocalSmtpServer.start();
        const wiring = await server.createMailTestWiring();
        const nameLookingLikeAddresses = `Eve" <${INTRUDER}>, "Mallory" <${SECOND_INTRUDER}>, Bob`;

        await wiring.manager.to({ address: "ada@example.test", name: nameLookingLikeAddresses }).send({ subject: "One name", text: "body" });

        const [received] = await server.waitForMails(1);

        expectNoInjectedRecipientOrHeader(received as ReceivedMail, ["ada@example.test"]);
        expect(received?.parsed.to).toEqual(expect.objectContaining({ value: [{ address: "ada@example.test", name: nameLookingLikeAddresses }] }));
    });
});

describe("SMTP header injection — values handed to the SMTP driver directly, past the module's rules", () =>
{
    LocalSmtpServer.installTeardown();

    liveTest("a line break in the subject, a display name, a custom header's value, an attachment's name, its media type and its content id still adds no header line and no recipient", async () =>
    {
        const server = await LocalSmtpServer.start();
        const mail = TestOutgoingMails.of({
            from: { address: "sender@example.test", name: `Sender${injectedLinesAfter(CRLF)}` },
            to: [{ address: "ada@example.test", name: `Ada${injectedLinesAfter(CRLF)}` }],
            replyTo: [{ address: "replies@example.test", name: `Replies${injectedLinesAfter("\n")}` }],
            subject: `Hello${injectedLinesAfter(CRLF)}`,
            html: "<p><img src=\"cid:logo@example.test\" alt=\"\"></p>",
            headers: [{ name: "X-Note", value: `fine${injectedLinesAfter(CRLF)}` }],
            attachments: [
                {
                    name: "logo.png",
                    mediaType: "image/png",
                    content: Uint8Array.of(0x89, 0x50, 0x4e, 0x47),
                    contentId: `logo@example.test>${injectedLinesAfter(CRLF)}`,
                },
                {
                    name: `report.txt${injectedLinesAfter(CRLF)}`,
                    mediaType: `text/plain${injectedLinesAfter(CRLF)}`,
                    content: new TextEncoder().encode("content"),
                    contentId: null,
                },
            ],
        });

        await LocalSmtpServer.sendAndClose(server.smtpDriver(), mail);

        const [received] = await server.waitForMails(1);

        expectNoInjectedRecipientOrHeader(received as ReceivedMail, ["ada@example.test"]);
        expect(headerCountOf(received as ReceivedMail, "X-Note")).toBe(1);
        expect(headerCountOf(received as ReceivedMail, "Reply-To")).toBe(1);
        expect(received?.parsed.attachments).toHaveLength(2);
    });
});
