import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { RequestScopeEndedError } from "#voltis/modules/Container/RequestScope/Errors/RequestScopeEndedError";
import { MailContentProblem } from "#voltis/modules/Mail/Enums/MailContentProblem";
import { MailFailureReason } from "#voltis/modules/Mail/Enums/MailFailureReason";
import { InvalidMailAddressError } from "#voltis/modules/Mail/Errors/InvalidMailAddressError";
import { InvalidMailClassError } from "#voltis/modules/Mail/Errors/InvalidMailClassError";
import { MailClosedError } from "#voltis/modules/Mail/Errors/MailClosedError";
import { MailContentError } from "#voltis/modules/Mail/Errors/MailContentError";
import { MailInTransactionError } from "#voltis/modules/Mail/Errors/MailInTransactionError";
import { MailQueueUnavailableError } from "#voltis/modules/Mail/Errors/MailQueueUnavailableError";
import { MailRejectedError } from "#voltis/modules/Mail/Errors/MailRejectedError";
import { MailTransportError } from "#voltis/modules/Mail/Errors/MailTransportError";
import { UnknownMailerError } from "#voltis/modules/Mail/Errors/UnknownMailerError";
import { MailFailedEvent } from "#voltis/modules/Mail/Events/MailFailedEvent";
import { MailSentEvent } from "#voltis/modules/Mail/Events/MailSentEvent";
import { MailMessage } from "#voltis/modules/Mail/MailMessage";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ScannedFixtureTree } from "#voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { FakeDatabase } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";
import { errorsCapturedBy, installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { MailTestWiring } from "#voltis/modules/Testing/Internal/Mail/MailTestWiring";
import type { MailTestWiringOptions } from "#voltis/modules/Testing/Internal/Mail/MailTestWiring";
import { runInEndingTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { GreetingWording } from "../fixtures/mail-classes-app/modules/Greetings/Application/Services/GreetingWording";
import { WelcomeMail } from "../fixtures/mail-classes-app/modules/Greetings/Application/Mail/WelcomeMail";
import { SendingBrokenSubjectMail } from "../fixtures/mail-classes-app/modules/Sending/Application/Mail/SendingBrokenSubjectMail";

/**
 * The two events a `send()` dispatches, which an application listens to
 * to know what became of its mail.
 *
 * A mail the driver took dispatches `MailSentEvent`. A mail that was not
 * sent dispatches `MailFailedEvent` with the reason: the server refused
 * it, it could not be handed to the server, or anything else, such as a
 * mail that could not be built, which has no subject to report. A call
 * that is refused before the mail is built dispatches nothing, and no
 * mail event is ever delivered inside a database transaction.
 */

const MAIL_CLASSES_APP_PATH: string = fileURLToPath(new URL("../fixtures/mail-classes-app", import.meta.url));

/** A message id on `example.test`, the domain of the wiring's configured sender: a version 4 uuid in angle brackets. */
const MESSAGE_ID_PATTERN: RegExp = /^<[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}@example\.test>$/;

/** `send()` as code with no types calls it, for the cases that hand it a value the types refuse. */
type UntypedPendingMail = {
    send(mail: unknown): Promise<unknown>;
};

/** A mail class declared here, outside every scanned folder, which the mail class guard refuses. */
class UnscannedMail extends MailMessage
{
    public override subject(): string
    {
        return "Never sent";
    }
}

let mailClassesTree: ScannedFixtureTree;

let logTransport: CapturingTransport;

let restoreLogger: () => void = () => undefined;

const fakeDatabases: FakeDatabase[] = [];

/** A wiring over a fresh container of the scanned mail classes, so a mail class is built as an app builds one. */
async function wiringOverMailClasses(options: MailTestWiringOptions = {}): Promise<MailTestWiring>
{
    return await MailTestWiring.create({ container: mailClassesTree.createContainer(), ...options });
}

/** A fake database the case's teardown releases. */
function fakeDatabase(): FakeDatabase
{
    const database = FakeDatabase.create();

    fakeDatabases.push(database);

    return database;
}

/** The one `MailSentEvent` the wiring heard; fails when it heard none, several, or any failed event. */
function onlySentEvent(wiring: MailTestWiring): MailSentEvent
{
    expect(wiring.events.namesHeard()).toEqual(["MailSentEvent"]);

    return wiring.events.sentEvents()[0] as MailSentEvent;
}

/** The one `MailFailedEvent` the wiring heard; fails when it heard none, several, or any sent event. */
function onlyFailedEvent(wiring: MailTestWiring): MailFailedEvent
{
    expect(wiring.events.namesHeard()).toEqual(["MailFailedEvent"]);

    return wiring.events.failedEvents()[0] as MailFailedEvent;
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

afterEach(async () =>
{
    for (const database of fakeDatabases.splice(0))
    {
        await database.release();
    }

    GreetingWording.resetBuiltCount();
    restoreLogger();
});

describe("MailSentEvent — a mail the driver took", () =>
{
    test("an inline mail's event carries the mail's id, its mailer, no mail class, everyone it was addressed to, and its subject", async () =>
    {
        const wiring = await wiringOverMailClasses();
        const sentMail = await wiring.manager
            .mailer("secondary")
            .to({ address: "ada@example.test", name: "Ada" })
            .cc("copied@example.test")
            .bcc("hidden@example.test")
            .send({ subject: "Disk nearly full", text: "web-1 is 91% full." });
        const event = onlySentEvent(wiring);

        expect(event.messageId).toBe(sentMail.messageId);
        expect(event.mailer).toBe("secondary");
        expect(event.mailClass).toBeNull();
        expect(event.subject).toBe("Disk nearly full");
        expect(event.recipients).toEqual({
            to: [{ address: "ada@example.test", name: "Ada" }],
            cc: [{ address: "copied@example.test", name: null }],
            bcc: [{ address: "hidden@example.test", name: null }],
        });
    });

    test("a mail class's event names the class, and carries the subject the class gave", async () =>
    {
        const wiring = await wiringOverMailClasses();

        await wiring.manager.to("ada@example.test").send(WelcomeMail, { name: "Ada" });

        const event = onlySentEvent(wiring);

        expect(event.mailClass).toBe("WelcomeMail");
        expect(event.subject).toBe("Welcome, Ada");
    });

    test("the event never carries a body: it holds the fields that say which mail it was, and nothing else", async () =>
    {
        const wiring = await wiringOverMailClasses();

        await wiring.manager.to("ada@example.test").send(WelcomeMail, { name: "Ada" });

        expect(Object.keys(onlySentEvent(wiring)).sort()).toEqual([
            "eventId", "mailClass", "mailer", "messageId", "occurredAt", "recipients", "subject",
        ]);
    });

    test("the subject is the one the mail was sent with, a line break in it replaced, never the text the call wrote", async () =>
    {
        const wiring = await wiringOverMailClasses();

        await wiring.manager.to("ada@example.test").send({ subject: "  Two\r\nlines  ", text: "body" });

        expect(onlySentEvent(wiring).subject).toBe(wiring.driver().sentMails[0]?.subject as string);
        expect(onlySentEvent(wiring).subject).not.toContain("\n");
    });

    test("a mail refused for one recipient and taken for another is a sent mail: one MailSentEvent, naming everyone it was addressed to", async () =>
    {
        const wiring = await wiringOverMailClasses();

        wiring.driver().refuseRecipient("gone@example.test");
        await wiring.manager.to(["kept@example.test", "gone@example.test"]).send({ subject: "Partly refused", text: "body" });

        expect(onlySentEvent(wiring).recipients.to.map((recipient) => recipient.address)).toEqual(["kept@example.test", "gone@example.test"]);
    });

    test("the event has been delivered by the time send() resolves, once for each mail", async () =>
    {
        const wiring = await wiringOverMailClasses();
        const first = await wiring.manager.to("ada@example.test").send({ subject: "First", text: "body" });
        const heardAfterTheFirst = wiring.events.namesHeard().length;
        const second = await wiring.manager.to("ada@example.test").send({ subject: "Second", text: "body" });

        expect(heardAfterTheFirst).toBe(1);
        expect(wiring.events.sentEvents().map((event) => event.messageId)).toEqual([first.messageId, second.messageId]);
    });

    test("a listener that throws does not fail the send or turn the mail into a failed one: the failure is logged, and send() resolves", async () =>
    {
        const wiring = await wiringOverMailClasses({
            registerListeners: (events) => events.listen(MailSentEvent, () =>
            {
                throw new Error("the application's listener broke");
            }),
        });

        const sentMail = await wiring.manager.to("ada@example.test").send({ subject: "Sent all the same", text: "body" });

        expect(sentMail.accepted).toEqual(["ada@example.test"]);
        expect(wiring.events.namesHeard()).toEqual(["MailSentEvent"]);
        expect((await errorsCapturedBy(logTransport)).map((logged) => logged.message)).toEqual([
            "A framework event's delivery failed. What the event reports already stands and is not affected. " +
            "The listeners registered after the one that failed did not run for this event.",
        ]);
    });
});

describe("MailFailedEvent — a mail that was not sent", () =>
{
    test("a mail every recipient of which the server refused permanently fails with reason rejected, its subject and the server's code in the message", async () =>
    {
        const wiring = await wiringOverMailClasses();

        wiring.driver().refuseRecipient("missing@example.test");

        const refusal = await FailureCapture.rejection(
            async () => await wiring.manager.to("missing@example.test").send({ subject: "To nobody", text: "body" }),
            MailRejectedError
        );
        const event = onlyFailedEvent(wiring);

        expect(refusal.isPermanent).toBe(true);
        expect(event.reason).toBe(MailFailureReason.Rejected);
        expect(event.subject).toBe("To nobody");
        expect(event.errorMessage).toBe(refusal.message);
        expect(event.errorMessage).toContain("(550)");
        expect(event.mailer).toBe("primary");
        expect(event.mailClass).toBeNull();
        expect(event.recipients.to).toEqual([{ address: "missing@example.test", name: null }]);
    });

    test("a temporary refusal is a failed mail too, with reason rejected, since send() does not try again", async () =>
    {
        const wiring = await wiringOverMailClasses();

        wiring.driver().refuseRecipient("greylisted@example.test", { responseCode: 451 });

        const refusal = await FailureCapture.rejection(
            async () => await wiring.manager.to("greylisted@example.test").send({ subject: "Refused for now", text: "body" }),
            MailRejectedError
        );
        const event = onlyFailedEvent(wiring);

        expect(refusal.isPermanent).toBe(false);
        expect(event.reason).toBe(MailFailureReason.Rejected);
        expect(event.errorMessage).toContain("said the refusal is temporary");
    });

    test("a mail that could not be handed to the server fails with reason transport, and keeps its subject", async () =>
    {
        const wiring = await wiringOverMailClasses();
        const transportFailure = new MailTransportError("primary", "ECONNECTION", "connection refused");

        wiring.driver().failNextSendWith(transportFailure);

        const thrown = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send(WelcomeMail, { name: "Ada" })
        );
        const event = onlyFailedEvent(wiring);

        expect(thrown).toBe(transportFailure);
        expect(event.reason).toBe(MailFailureReason.Transport);
        expect(event.subject).toBe("Welcome, Ada");
        expect(event.mailClass).toBe("WelcomeMail");
        expect(event.errorMessage).toBe(transportFailure.message);
    });

    test("any other failure of the driver, an error of no known kind or a thrown value that is no error, fails with reason error", async () =>
    {
        const wiring = await wiringOverMailClasses();

        wiring.driver().failNextSendWith(new Error("the driver broke"));
        await FailureCapture.rejection(async () => await wiring.manager.to("ada@example.test").send({ subject: "First", text: "body" }));
        wiring.driver().failNextSendWith("a thrown string");
        await FailureCapture.rejection(async () => await wiring.manager.to("ada@example.test").send({ subject: "Second", text: "body" }));

        expect(wiring.events.failedEvents().map((event) => [event.subject, event.reason, event.errorMessage])).toEqual([
            ["First", "error", "the driver broke"],
            ["Second", "error", "a thrown string"],
        ]);
    });

    test("the failure's message reaches the event on one line, however many lines it was thrown with", async () =>
    {
        const wiring = await wiringOverMailClasses();

        wiring.driver().failNextSendWith(new Error("first line\r\nsecond line\nthird line"));
        await FailureCapture.rejection(async () => await wiring.manager.to("ada@example.test").send({ subject: "Multi-line failure", text: "body" }));

        const errorMessage = onlyFailedEvent(wiring).errorMessage;

        expect(errorMessage).not.toMatch(/[\r\n]/);
        expect(errorMessage).toContain("first line");
        expect(errorMessage).toContain("third line");
    });

    test("an inline mail that could not be built fails with reason error and no subject, under an id made before the mail was built", async () =>
    {
        const wiring = await wiringOverMailClasses();
        const refusal = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send({ subject: "   ", text: "body" }),
            MailContentError
        );
        const event = onlyFailedEvent(wiring);

        expect(refusal.problem).toBe(MailContentProblem.EmptySubject);
        expect(event.reason).toBe(MailFailureReason.Error);
        expect(event.subject).toBeNull();
        expect(event.messageId).toMatch(MESSAGE_ID_PATTERN);
        expect(event.errorMessage).toBe(refusal.message);
        expect(event.recipients.to).toEqual([{ address: "ada@example.test", name: null }]);
        expect(wiring.driver().sentMails).toEqual([]);
    });

    test("a mail class whose own code throws while it is built fails with reason error, naming the class, with no subject", async () =>
    {
        const wiring = await wiringOverMailClasses();
        const thrown = await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send(SendingBrokenSubjectMail)
        );
        const event = onlyFailedEvent(wiring);

        expect((thrown as Error).message).toBe("the subject could not be worked out");
        expect(event.reason).toBe(MailFailureReason.Error);
        expect(event.mailClass).toBe("SendingBrokenSubjectMail");
        expect(event.subject).toBeNull();
        expect(event.errorMessage).toBe("the subject could not be worked out");
    });

    test("a failed mail dispatches one MailFailedEvent and no MailSentEvent, delivered before send() rejects", async () =>
    {
        const wiring = await wiringOverMailClasses();
        let heardWhenTheSendRejected: readonly string[] = [];

        wiring.driver().failNextSendWith(new MailTransportError("primary", "ETIMEDOUT", "timed out"));
        await wiring.manager.to("ada@example.test").send({ subject: "Lost", text: "body" }).catch(() =>
        {
            heardWhenTheSendRejected = wiring.events.namesHeard();
        });

        expect(heardWhenTheSendRejected).toEqual(["MailFailedEvent"]);
        expect(wiring.events.namesHeard()).toEqual(["MailFailedEvent"]);
    });
});

describe("no event for a call refused before the mail is built", () =>
{
    test("a mailer nobody declared, and an address that is not one, are refused where they are named", async () =>
    {
        const wiring = await wiringOverMailClasses();

        FailureCapture.thrown(() => wiring.manager.mailer("postmark"), UnknownMailerError);
        FailureCapture.thrown(() => wiring.manager.to("not an address"), InvalidMailAddressError);

        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("a value that is not a mail class, a mail built with new, and a mail class outside the scanned folders are each refused by the guard", async () =>
    {
        const wiring = await wiringOverMailClasses();
        const strayValues: readonly unknown[] = ["WelcomeMail", class NotAMail {}, new UnscannedMail(), UnscannedMail];

        for (const strayValue of strayValues)
        {
            // Each value is one the types refuse, handed over as code with no types would hand it.
            const untypedPendingMail = wiring.manager.to("ada@example.test") as unknown as UntypedPendingMail;

            await FailureCapture.rejection(async () => await untypedPendingMail.send(strayValue), InvalidMailClassError);
        }

        expect(wiring.events.namesHeard()).toEqual([]);
        expect(wiring.driver().sentMails).toEqual([]);
    });

    test("a send after the module has closed dispatches nothing", async () =>
    {
        const wiring = await wiringOverMailClasses();

        await wiring.manager.close();
        await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").send({ subject: "Too late", text: "body" }),
            MailClosedError
        );

        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("a send from work that outlived its request dispatches nothing", async () =>
    {
        const wiring = await wiringOverMailClasses();
        const requestEnded = Promise.withResolvers<void>();
        const leftRunning = await runInEndingTestRequestScope(() => ({
            refusal: (async () =>
            {
                await requestEnded.promise;

                return await FailureCapture.rejection(
                    async () => await wiring.manager.to("ada@example.test").send({ subject: "Too late", text: "body" }),
                    RequestScopeEndedError
                );
            })(),
        }));

        requestEnded.resolve();

        expect((await leftRunning.refusal).serviceLabel).toBe("The send of an inline mail");

        expect(wiring.events.namesHeard()).toEqual([]);
    });

    test("a queueing refused because the application has no queue dispatches nothing", async () =>
    {
        const wiring = await wiringOverMailClasses();

        await FailureCapture.rejection(
            async () => await wiring.manager.to("ada@example.test").queue({ subject: "Later", text: "body" }),
            MailQueueUnavailableError
        );

        expect(wiring.events.namesHeard()).toEqual([]);
    });
});

describe("no mail event is delivered inside a database transaction", () =>
{
    test("a send refused inside a transaction dispatches nothing, so no listener runs inside a transaction that may yet roll back", async () =>
    {
        const database = fakeDatabase();
        const wiring = await MailTestWiring.create({ database: database });

        await database.manager.connection().transaction(async () =>
        {
            await FailureCapture.rejection(
                async () => await wiring.manager.to("ada@example.test").send({ subject: "Inside", text: "body" }),
                MailInTransactionError
            );
        });

        expect(wiring.events.recorder.deliveries()).toEqual([]);
    });

    test("a send from a transaction's afterCommit() hook, and one that failed there, each deliver their event once the transaction is no longer open", async () =>
    {
        const database = fakeDatabase();
        const wiring = await MailTestWiring.create({ database: database });

        await database.manager.connection().transaction(async (transaction) =>
        {
            transaction.afterCommit(async () =>
            {
                await wiring.manager.to("ada@example.test").send({ subject: "After the commit", text: "body" });
                wiring.driver().failNextSendWith(new MailTransportError("primary", "ECONNECTION", "connection refused"));
                await FailureCapture.rejection(
                    async () => await wiring.manager.to("ada@example.test").send({ subject: "Lost after the commit", text: "body" }),
                    MailTransportError
                );
            });
        });

        expect(wiring.events.recorder.deliveries().map((delivery) => [delivery.eventName, delivery.insideOpenTransaction])).toEqual([
            ["MailSentEvent", false],
            ["MailFailedEvent", false],
        ]);
    });
});
