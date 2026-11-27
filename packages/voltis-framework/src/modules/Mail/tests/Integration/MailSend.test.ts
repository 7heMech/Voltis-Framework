import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import type { MailDriver } from "@voltis/modules/Mail/Drivers/Contracts/MailDriver";
import { MailContentProblem } from "@voltis/modules/Mail/Enums/MailContentProblem";
import { MailClosedError } from "@voltis/modules/Mail/Errors/MailClosedError";
import { MailContentError } from "@voltis/modules/Mail/Errors/MailContentError";
import { UnknownMailerError } from "@voltis/modules/Mail/Errors/UnknownMailerError";
import type { OutgoingMail } from "@voltis/modules/Mail/Types/OutgoingMail";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ScannedFixtureTree } from "@voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { installCapturingLogger, warningsCapturedBy } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { InMemoryMailDriver } from "@voltis/modules/Testing/Internal/Mail/InMemoryMailDriver";
import { MailTestWiring } from "@voltis/modules/Testing/Internal/Mail/MailTestWiring";
import type { MailTestWiringOptions } from "@voltis/modules/Testing/Internal/Mail/MailTestWiring";
import { GreetingWording } from "../fixtures/mail-classes-app/modules/Greetings/Application/Services/GreetingWording";
import { WelcomeMail } from "../fixtures/mail-classes-app/modules/Greetings/Application/Mail/WelcomeMail";
import { SendingNamedSenderMail } from "../fixtures/mail-classes-app/modules/Sending/Application/Mail/SendingNamedSenderMail";

/**
 * A mail sent now, through the manager, as far as the mailer's driver:
 * what the driver is handed for a mail class and for an inline mail, which
 * mailer it goes through, who it is from, the id it carries, and what
 * `send()` resolves with. Then the two ways a send is turned away here: a
 * mailer nobody declared, and an application that has shut down.
 */

const MAIL_CLASSES_APP_PATH: string = fileURLToPath(new URL("../fixtures/mail-classes-app", import.meta.url));

/** A message id on `domain`: a version 4 uuid, in angle brackets. */
function messageIdPatternOn(domain: string): RegExp
{
    return new RegExp(`^<[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}@${domain.replaceAll(".", "\\.")}>$`);
}

let mailClassesTree: ScannedFixtureTree;

let logTransport: CapturingTransport;

let restoreLogger: () => void = () => undefined;

/** A wiring over a fresh container of the scanned mail classes, so a mail class is built as an app builds one. */
async function wiringOverMailClasses(options: MailTestWiringOptions = {}): Promise<MailTestWiring>
{
    return await MailTestWiring.create({ container: mailClassesTree.createContainer(), ...options });
}

/** A wiring whose config names no sender, so a mail's sender comes from the call or the mail class alone. */
async function wiringWithoutConfiguredSender(options: MailTestWiringOptions = {}): Promise<MailTestWiring>
{
    return await wiringOverMailClasses({ ...options, configuresSender: false });
}

/** The one mail the default mailer's driver was handed; fails when it was handed none or several. */
function onlyMailSentThrough(wiring: MailTestWiring, mailerName?: string): OutgoingMail
{
    const sentMails = wiring.driver(mailerName).sentMails;

    expect(sentMails).toHaveLength(1);

    return sentMails[0] as OutgoingMail;
}

/** A driver that records its `close()` calls and can be told to fail them, for the cases about shutdown. */
function closeRecordingDriver(closeLog: string[], label: string, closeFailure: Error | null = null): MailDriver
{
    return {
        send: async function(mail: OutgoingMail)
        {
            return { accepted: mail.to.map((recipient) => recipient.address), rejected: [], providerMessageId: null };
        },
        close: async function()
        {
            closeLog.push(label);

            if (closeFailure !== null)
            {
                throw closeFailure;
            }
        },
    };
}

beforeAll(async () =>
{
    mailClassesTree = await ScannedFixtureTree.scan(MAIL_CLASSES_APP_PATH);
});

beforeEach(() =>
{
    const capture = installCapturingLogger();

    logTransport = capture.transport;
    restoreLogger = capture.restore;
});

afterEach(() =>
{
    GreetingWording.resetBuiltCount();
    restoreLogger();
});

describe("send() — what the mailer's driver is handed", () =>
{
    test("an inline mail reaches the driver with its subject and text, no HTML body, its recipients checked, and the configured sender", async () =>
    {
        const wiring = await wiringOverMailClasses();

        await wiring.manager.to({ address: "ada@example.test", name: "Ada Lovelace" }).send({ subject: "Disk nearly full", text: "web-1 is 91% full." });

        const sent = onlyMailSentThrough(wiring);

        expect(sent.subject).toBe("Disk nearly full");
        expect(sent.text).toBe("web-1 is 91% full.");
        expect(sent.html).toBeNull();
        expect(sent.to).toEqual([{ address: "ada@example.test", name: "Ada Lovelace" }]);
        expect(sent.from).toEqual({ address: "hello@example.test", name: "Example" });
        expect([sent.cc, sent.bcc, sent.replyTo, sent.headers, sent.attachments]).toEqual([[], [], [], [], []]);
    });

    test("a mail class is built by the container, with its dependency, and given the props the call passed", async () =>
    {
        const wiring = await wiringOverMailClasses();

        await wiring.manager.to("ada@example.test").send(WelcomeMail, { name: "Ada" });

        const sent = onlyMailSentThrough(wiring);

        expect(sent.subject).toBe("Welcome, Ada");
        expect(sent.html).toContain("Hello Ada");
        expect(sent.text).toBe("Hello Ada\n\nThank you for joining.");
        expect(GreetingWording.builtCount).toBe(1);
    });

    test("a mail class that takes no props is sent with the class alone", async () =>
    {
        const wiring = await wiringOverMailClasses();

        await wiring.manager.to("ada@example.test").send(SendingNamedSenderMail);

        expect(onlyMailSentThrough(wiring).subject).toBe("From the billing team");
    });

    test("one send is one email to everyone it names: each to(), cc() and bcc() adds to its list, and the last replyTo() stands", async () =>
    {
        const wiring = await wiringOverMailClasses();

        await wiring.manager
            .to("first@example.test")
            .to(["second@example.test", { address: "third@example.test", name: "Third" }])
            .cc("copied@example.test")
            .cc("also-copied@example.test")
            .bcc("hidden@example.test")
            .replyTo("ignored@example.test")
            .replyTo("support@example.test")
            .send({ subject: "To everyone", text: "body" });

        const sent = onlyMailSentThrough(wiring);

        expect(sent.to.map((recipient) => recipient.address)).toEqual(["first@example.test", "second@example.test", "third@example.test"]);
        expect(sent.cc.map((recipient) => recipient.address)).toEqual(["copied@example.test", "also-copied@example.test"]);
        expect(sent.bcc.map((recipient) => recipient.address)).toEqual(["hidden@example.test"]);
        expect(sent.replyTo.map((recipient) => recipient.address)).toEqual(["support@example.test"]);
    });

    test("send() resolves with the mail's id and what the driver reported: everyone in to, cc and bcc accepted, nobody refused", async () =>
    {
        const wiring = await wiringOverMailClasses();

        const sentMail = await wiring.manager
            .to("ada@example.test")
            .cc("copied@example.test")
            .bcc("hidden@example.test")
            .send({ subject: "Receipt", text: "body" });

        expect(sentMail).toEqual({
            messageId: onlyMailSentThrough(wiring).messageId,
            accepted: ["ada@example.test", "copied@example.test", "hidden@example.test"],
            rejected: [],
            providerMessageId: null,
        });
    });
});

describe("send() — which mailer the mail goes through", () =>
{
    test("to() on the manager sends through the mailer config/mail.ts names as the default", async () =>
    {
        const wiring = await wiringOverMailClasses({ mail: { default: "secondary" } });

        await wiring.manager.to("ada@example.test").send({ subject: "Through the default", text: "body" });

        expect(wiring.driver("secondary").sentMails.map((mail) => mail.subject)).toEqual(["Through the default"]);
        expect(wiring.driver("primary").sentMails).toEqual([]);
    });

    test("mailer(name) sends through the mailer it names, and mailer() with no name is the default one", async () =>
    {
        const wiring = await wiringOverMailClasses();
        const named = wiring.manager.mailer("secondary");
        const unnamed = wiring.manager.mailer();

        await named.to("ada@example.test").send({ subject: "Through the second", text: "body" });
        await unnamed.to("ada@example.test").send({ subject: "Through the first", text: "body" });

        expect([named.name, unnamed.name]).toEqual(["secondary", "primary"]);
        expect(wiring.driver("secondary").sentMails.map((mail) => mail.subject)).toEqual(["Through the second"]);
        expect(wiring.driver("primary").sentMails.map((mail) => mail.subject)).toEqual(["Through the first"]);
    });

    test("a mailer config/mail.ts does not declare is refused where it is named, listing the mailers it does declare", async () =>
    {
        const wiring = await wiringOverMailClasses();
        const refusal = FailureCapture.thrown(() => wiring.manager.mailer("postmark"), UnknownMailerError);

        expect(refusal.mailerName).toBe("postmark");
        expect(refusal.declaredMailerNames).toEqual(["primary", "secondary"]);
        expect(refusal.message).toBe("No mailer is named 'postmark'. config/mail.ts declares: primary, secondary.");
    });

    test("a mailer named by a word every object carries, such as constructor, is refused like any other undeclared name", async () =>
    {
        const wiring = await wiringOverMailClasses();

        for (const inheritedName of ["constructor", "toString", "__proto__", ""])
        {
            const refusal = FailureCapture.thrown(() => wiring.manager.mailer(inheritedName), UnknownMailerError);

            expect(refusal.mailerName).toBe(inheritedName);
        }
    });
});

describe("send() — who the mail is from", () =>
{
    test("with no sender named anywhere else, the mail is from mail.from", async () =>
    {
        const wiring = await wiringOverMailClasses({ mail: { from: { address: "noreply@config.example.test", name: "Config" } } });

        await wiring.manager.to("ada@example.test").send({ subject: "From the config", text: "body" });

        expect(onlyMailSentThrough(wiring).from).toEqual({ address: "noreply@config.example.test", name: "Config" });
    });

    test("a mail class's own from() goes over mail.from", async () =>
    {
        const wiring = await wiringOverMailClasses();

        await wiring.manager.to("ada@example.test").send(SendingNamedSenderMail);

        expect(onlyMailSentThrough(wiring).from).toEqual({ address: "billing@class.example.test", name: "Billing" });
    });

    test("the call's from() goes over the mail class's from() and over mail.from", async () =>
    {
        const wiring = await wiringOverMailClasses();

        await wiring.manager.to("ada@example.test").from({ address: "ceo@call.example.test", name: "The CEO" }).send(SendingNamedSenderMail);
        await wiring.manager.to("ada@example.test").from("plain@call.example.test").send({ subject: "Inline", text: "body" });

        expect(wiring.driver().sentMails.map((mail) => mail.from)).toEqual([
            { address: "ceo@call.example.test", name: "The CEO" },
            { address: "plain@call.example.test", name: null },
        ]);
    });

    test("an inline mail's own from goes over mail.from, and under the call's from()", async () =>
    {
        const wiring = await wiringOverMailClasses();

        await wiring.manager.to("ada@example.test").send({ subject: "Inline sender", text: "body", from: "inline@mail.example.test" });
        await wiring.manager.to("ada@example.test").from("call@call.example.test").send({ subject: "Call sender", text: "body", from: "inline@mail.example.test" });

        expect(wiring.driver().sentMails.map((mail) => mail.from.address)).toEqual(["inline@mail.example.test", "call@call.example.test"]);
    });

    test("with no sender in the call, the mail or the config, the mail cannot be built, and the refusal says where to name one", async () =>
    {
        const wiring = await wiringWithoutConfiguredSender();
        const refusal = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send({ subject: "From nobody", text: "body" }),
            MailContentError
        );

        expect(refusal.problem).toBe(MailContentProblem.NoSender);
        expect(refusal.message).toContain("Set mail.from in config/mail.ts, or name a sender with from().");
        expect(wiring.driver().sentMails).toEqual([]);
    });
});

describe("send() — the id the mail carries", () =>
{
    test("the id is on mail.from's domain, whoever the call or the mail class says the mail is from", async () =>
    {
        const wiring = await wiringOverMailClasses({ mail: { from: { address: "noreply@config.example.test" } } });

        await wiring.manager.to("ada@example.test").from("ceo@call.example.test").send(SendingNamedSenderMail);

        expect(onlyMailSentThrough(wiring).messageId).toMatch(messageIdPatternOn("config.example.test"));
    });

    test("with no mail.from, the id is on the domain of the sender the call named", async () =>
    {
        const wiring = await wiringWithoutConfiguredSender();

        await wiring.manager.to("ada@example.test").from("ceo@call.example.test").send({ subject: "Named by the call", text: "body" });

        expect(onlyMailSentThrough(wiring).messageId).toMatch(messageIdPatternOn("call.example.test"));
    });

    test("with no mail.from and no sender in the call, the id is on app.url's host, even when the mail class names a sender", async () =>
    {
        const wiring = await wiringWithoutConfiguredSender({ applicationUrl: "https://shop.example.test:8443/base" });

        await wiring.manager.to("ada@example.test").send(SendingNamedSenderMail);

        const sent = onlyMailSentThrough(wiring);

        expect(sent.messageId).toMatch(messageIdPatternOn("shop.example.test"));
        expect(sent.from.address).toBe("billing@class.example.test");
    });

    test("with no app.url either, the id is on localhost", async () =>
    {
        const wiring = await wiringWithoutConfiguredSender({ applicationUrl: null });

        await wiring.manager.to("ada@example.test").send(SendingNamedSenderMail);

        expect(onlyMailSentThrough(wiring).messageId).toMatch(messageIdPatternOn("localhost"));
    });

    test("every send makes an id of its own, and send() resolves with the id the driver was handed", async () =>
    {
        const wiring = await wiringOverMailClasses();
        const first = await wiring.manager.to("ada@example.test").send({ subject: "First", text: "body" });
        const second = await wiring.manager.to("ada@example.test").send({ subject: "Second", text: "body" });

        expect(first.messageId).not.toBe(second.messageId);
        expect(wiring.driver().sentMails.map((mail) => mail.messageId)).toEqual([first.messageId, second.messageId]);
    });
});

describe("send() — a recipient the mail server refused beside one it accepted", () =>
{
    test("the mail is still sent: send() resolves naming who was refused, and a warning on the Mail channel names the mail, the mailer and them", async () =>
    {
        const wiring = await wiringOverMailClasses();

        wiring.driver().refuseRecipient("gone@example.test");

        const sentMail = await wiring.manager
            .to(["kept@example.test", "gone@example.test"])
            .send({ subject: "Partly refused", text: "body" });

        expect(sentMail.accepted).toEqual(["kept@example.test"]);
        expect(sentMail.rejected).toEqual(["gone@example.test"]);
        expect(onlyMailSentThrough(wiring).subject).toBe("Partly refused");
        expect(await warningsCapturedBy(logTransport)).toEqual([{
            message: "A mail was sent, but the mail server refused some of its recipients. The others were sent it.",
            context: { messageId: sentMail.messageId, mailer: "primary", refusedRecipients: ["gone@example.test"] },
        }]);
    });

    test("a mail everyone accepted logs no warning", async () =>
    {
        const wiring = await wiringOverMailClasses();

        await wiring.manager.to("kept@example.test").send({ subject: "Accepted", text: "body" });

        expect(await warningsCapturedBy(logTransport)).toEqual([]);
    });
});

describe("the mailers' drivers — replaced and closed", () =>
{
    test("replaceDriver() closes the driver it replaces, and the next send goes through the new one", async () =>
    {
        const wiring = await wiringOverMailClasses();
        const replaced = wiring.driver();
        const replacement = new InMemoryMailDriver("primary");

        await wiring.manager.replaceDriver("primary", replacement);
        await wiring.manager.to("ada@example.test").send({ subject: "Through the replacement", text: "body" });

        expect(replaced.timesClosed).toBe(1);
        expect(replaced.sentMails).toEqual([]);
        expect(replacement.sentMails.map((mail) => mail.subject)).toEqual(["Through the replacement"]);
    });

    test("replaceDriver() for a mailer the config does not declare is refused, and gives that name no driver", async () =>
    {
        const wiring = await wiringOverMailClasses();
        const refusal = await FailureCapture.rejection(
            async () => await wiring.manager.replaceDriver("postmark", new InMemoryMailDriver("postmark")),
            UnknownMailerError
        );

        expect(refusal.mailerName).toBe("postmark");
        expect(FailureCapture.thrown(() => wiring.manager.mailer("postmark"), UnknownMailerError).mailerName).toBe("postmark");
    });

    test("close() closes every driver once, and a second close() closes none again", async () =>
    {
        const wiring = await wiringOverMailClasses();

        await wiring.manager.close();
        await wiring.manager.close();

        expect([wiring.driver("primary").timesClosed, wiring.driver("secondary").timesClosed]).toEqual([1, 1]);
    });

    test("a driver that fails to close does not stop the others closing, and the first failure is thrown once all were tried", async () =>
    {
        const wiring = await wiringOverMailClasses();
        const closeLog: string[] = [];
        const firstFailure = new Error("the first driver could not close");

        await wiring.manager.replaceDriver("primary", closeRecordingDriver(closeLog, "primary", firstFailure));
        await wiring.manager.replaceDriver("secondary", closeRecordingDriver(closeLog, "secondary", new Error("the second driver could not close")));

        const thrown = await FailureCapture.rejection(async () => await wiring.manager.close());

        expect(thrown).toBe(firstFailure);
        expect(closeLog).toEqual(["primary", "secondary"]);
    });
});

describe("send() — after the application has shut down", () =>
{
    test("a send after close() is refused with MailClosedError, naming the mail class or saying the mail was inline, and reaches no driver", async () =>
    {
        const wiring = await wiringOverMailClasses();

        await wiring.manager.close();

        const classRefusal = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send(WelcomeMail, { name: "Ada" }),
            MailClosedError
        );
        const inlineRefusal = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send({ subject: "Too late", text: "body" }),
            MailClosedError
        );

        expect(classRefusal.mailName).toBe("The mail 'WelcomeMail'");
        expect(classRefusal.message).toStartWith(
            "The mail 'WelcomeMail' cannot be sent, queued or previewed: the application is shutting down"
        );
        expect(inlineRefusal.mailName).not.toBe(classRefusal.mailName);
        expect(inlineRefusal.message).toContain("cannot be sent, queued or previewed: the application is shutting down");
        expect(wiring.driver().sentMails).toEqual([]);
        // The mail class was never built: a refusal comes before any of the mail's own code runs.
        expect(GreetingWording.builtCount).toBe(0);
    });

    test("a mailer taken before close() is refused too, since it sends through the same closed module", async () =>
    {
        const wiring = await wiringOverMailClasses();
        const pending = wiring.manager.mailer("secondary").to("ada@example.test");

        await wiring.manager.close();

        await FailureCapture.rejection(async () => await pending.send({ subject: "Too late", text: "body" }), MailClosedError);
        expect(wiring.driver("secondary").sentMails).toEqual([]);
    });
});
