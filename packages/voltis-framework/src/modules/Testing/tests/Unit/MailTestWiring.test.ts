import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { MailSentEvent } from "@voltis/modules/Mail/Events/MailSentEvent";
import { MailConfigInvalidError } from "@voltis/modules/Mail/Errors/MailConfigInvalidError";
import { MailInTransactionError } from "@voltis/modules/Mail/Errors/MailInTransactionError";
import { MailQueueUnavailableError } from "@voltis/modules/Mail/Errors/MailQueueUnavailableError";
import { MailTransportError } from "@voltis/modules/Mail/Errors/MailTransportError";
import type { MailManager } from "@voltis/modules/Mail/MailManager";
import { ScannedFixtureTree } from "@voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { ensureTestLoggerBootstrapped, flushTestLogger, installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { MailTestWiring } from "@voltis/modules/Testing/Internal/Mail/MailTestWiring";
import { GreetingWording } from "../../../Mail/tests/fixtures/mail-classes-app/modules/Greetings/Application/Services/GreetingWording";
import { WelcomeMail } from "../../../Mail/tests/fixtures/mail-classes-app/modules/Greetings/Application/Mail/WelcomeMail";

/**
 * The Mail module as `MailTestWiring` assembles it for the module's own
 * suites: the parts the boot builds, the in-memory drivers, the event
 * recording, and the three things a case adds — a database whose
 * transactions the module can see, a container of scanned mail classes,
 * and a queue that records what it is handed.
 */

const MAIL_CLASSES_APP_PATH: string = fileURLToPath(new URL("../../../Mail/tests/fixtures/mail-classes-app", import.meta.url));

let mailClassesTree: ScannedFixtureTree;

const fakeDatabases: FakeDatabase[] = [];

/** A fake database the case's teardown releases. */
function fakeDatabase(): FakeDatabase
{
    const database = FakeDatabase.create();

    fakeDatabases.push(database);

    return database;
}

beforeAll(async () =>
{
    // A fake database logs its shutdown when it is released.
    ensureTestLoggerBootstrapped();
    mailClassesTree = await ScannedFixtureTree.scan(MAIL_CLASSES_APP_PATH);
});

afterEach(async () =>
{
    for (const database of fakeDatabases.splice(0))
    {
        await database.release();
    }

    GreetingWording.resetBuiltCount();
});

describe("MailTestWiring — the module it assembles", () =>
{
    test("a send through the manager reaches the default mailer's in-memory driver, and a named mailer's reaches its own", async () =>
    {
        const wiring = await MailTestWiring.create();

        await wiring.manager.to("ada@example.test").send({ subject: "To the default", text: "body" });
        await wiring.manager.mailer("secondary").to("ada@example.test").send({ subject: "To the second", text: "body" });

        expect(wiring.driver().sentMails.map((mail) => mail.subject)).toEqual(["To the default"]);
        expect(wiring.driver("secondary").sentMails.map((mail) => mail.subject)).toEqual(["To the second"]);
        expect(wiring.driver().sentMails[0]?.from).toEqual({ address: "hello@example.test", name: "Example" });
    });

    test("the config is validated as the boot validates it, so a case cannot build a module the boot would refuse", async () =>
    {
        const building = MailTestWiring.create({ mail: { default: "missing" } });

        await expect(building).rejects.toBeInstanceOf(MailConfigInvalidError);
        await expect(building).rejects.toHaveProperty("configKeyPath", "mail.default");
    });

    test("applicationUrl reaches the settings the message id and links are made from, and a default stands in when a case names none", async () =>
    {
        const named = await MailTestWiring.create({ applicationUrl: "https://named.example.test:8443/base" });
        const unnamed = await MailTestWiring.create();

        expect(named.settings.applicationHost).toBe("named.example.test");
        expect(unnamed.settings.applicationHost).toBe(new URL(MailTestWiring.DEFAULT_APPLICATION_URL).hostname);
    });

    test("with configuresSender off, the config has no mail.from at all, so a mail takes the sender its call names and its id the app's host", async () =>
    {
        const wiring = await MailTestWiring.create({ configuresSender: false, applicationUrl: "https://shop.example.test" });

        await wiring.manager.to("ada@example.test").from("billing@elsewhere.example.test").send({ subject: "From the call", text: "body" });

        expect(wiring.settings.defaultSender).toBeNull();
        expect(wiring.driver().sentMails[0]?.from).toEqual({ address: "billing@elsewhere.example.test", name: null });
    });

    test("configuresSender off beside a mail.from is refused, never silently resolved one way", async () =>
    {
        await expect(MailTestWiring.create({ configuresSender: false, mail: { from: { address: "hello@example.test" } } }))
            .rejects.toThrow("the two contradict each other");
    });

    test("the manager is on the container under the type name the Mail module registers it by, so a class the container builds is given this one", async () =>
    {
        const wiring = await MailTestWiring.create();

        expect(await wiring.container.resolve<MailManager>("MailManager")).toBe(wiring.manager);
    });

    test("with replacesDrivers off, the configured log driver sends, and driver() refuses, naming the option", async () =>
    {
        const capture = installCapturingLogger();

        try
        {
            const wiring = await MailTestWiring.create({ replacesDrivers: false });

            await wiring.manager.to("ada@example.test").send({ subject: "Through the log", text: "body" });
            await flushTestLogger();

            expect(capture.transport.records().some((record) => record.message.includes("'primary' mailer wrote a mail to the log"))).toBe(true);
            expect(() => wiring.driver()).toThrow("replacesDrivers: false");
        }
        finally
        {
            capture.restore();
        }
    });

    test("driver() for a mailer the config does not declare fails, naming it", async () =>
    {
        const wiring = await MailTestWiring.create();

        expect(() => wiring.driver("nowhere")).toThrow("The mailer 'nowhere' has no in-memory driver");
    });
});

describe("MailTestWiring — the events a send dispatches", () =>
{
    test("a send's MailSentEvent reaches the recording, outside any transaction", async () =>
    {
        const wiring = await MailTestWiring.create();

        await wiring.manager.to("ada@example.test").send({ subject: "Heard", text: "body" });

        expect(wiring.events.namesHeard()).toEqual(["MailSentEvent"]);
        expect(wiring.events.sentEvents()[0]?.subject).toBe("Heard");
        expect(wiring.events.failedEvents()).toEqual([]);
        expect(wiring.events.recorder.deliveries()[0]?.insideOpenTransaction).toBe(false);
    });

    test("a send the driver fails is thrown, and its MailFailedEvent reaches the recording with the reason the failure maps to", async () =>
    {
        const wiring = await MailTestWiring.create();
        const transportFailure = new MailTransportError("primary", "ECONNECTION", "the server went away");

        wiring.driver().failNextSendWith(transportFailure);

        await expect(wiring.manager.to("ada@example.test").send({ subject: "Lost", text: "body" })).rejects.toBe(transportFailure);
        expect(wiring.events.namesHeard()).toEqual(["MailFailedEvent"]);
        expect(wiring.events.failedEvents()[0]?.reason).toBe("transport");
        expect(wiring.events.failedEvents()[0]?.subject).toBe("Lost");
        expect(wiring.events.sentEvents()).toEqual([]);
    });

    test("registerListeners' listeners hear after the recorder, and recorderOptions.observe is read at each delivery", async () =>
    {
        const heardBy: string[] = [];
        const wiring = await MailTestWiring.create({
            registerListeners: (events) => events.listen(MailSentEvent, () =>
            {
                heardBy.push("listener");
            }),
            recorderOptions: { observe: () => `sent so far: ${heardBy.length}` },
        });

        await wiring.manager.to("ada@example.test").send({ subject: "Observed", text: "body" });

        expect(heardBy).toEqual(["listener"]);
        expect(wiring.events.recorder.deliveries()[0]?.observation).toBe("sent so far: 0");
    });
});

describe("MailTestWiring — a database, scanned mail classes and a queue", () =>
{
    test("with a fake database, its manager is the one the module asks, so a send inside one of its transactions is refused", async () =>
    {
        const database = fakeDatabase();
        const wiring = await MailTestWiring.create({ database: database });
        let refusal: unknown = null;

        await database.manager.connection().transaction(async () =>
        {
            refusal = await wiring.manager.to("ada@example.test").send({ subject: "Inside", text: "body" }).then(
                () => null,
                (sendError: unknown) => sendError
            );
        });

        expect(refusal).toBeInstanceOf(MailInTransactionError);
        expect(wiring.container).toBe(database.container);
        expect(wiring.driver().sentMails).toEqual([]);
    });

    test("over a scanned tree's container, a mail class is built with its dependency, and the database's manager is registered there too", async () =>
    {
        const database = fakeDatabase();
        const container = mailClassesTree.createContainer();
        const wiring = await MailTestWiring.create({ container: container, database: database });

        await wiring.manager.to("ada@example.test").send(WelcomeMail, { name: "Ada" });

        expect(wiring.driver().sentMails.map((mail) => mail.subject)).toEqual(["Welcome, Ada"]);
        expect(wiring.driver().sentMails[0]?.html).toContain("Hello Ada");
        expect(GreetingWording.builtCount).toBe(1);
        expect(await container.resolve(DatabaseManager)).toBe(database.manager);
        expect(wiring.events.sentEvents()[0]?.mailClass).toBe("WelcomeMail");
    });

    test("withQueue records what queue() hands the framework job queue, on the application's queue, and sends nothing", async () =>
    {
        const wiring = await MailTestWiring.create({ withQueue: true });

        await wiring.manager.to("ada@example.test").queue({ subject: "Later", text: "body" });

        expect(wiring.pushes).toHaveLength(1);
        expect(wiring.pushes[0]?.route).toBe("application-queue");
        expect(wiring.pushes[0]?.jobName).toBe("DeliverQueuedMailOnceJob");
        // A call with no options hands the queue an empty set of them.
        expect(wiring.pushes[0]?.options).toEqual({});
        expect(wiring.driver().sentMails).toEqual([]);
    });

    test("without withQueue, the app has no Queue module, so queue() is refused", async () =>
    {
        const wiring = await MailTestWiring.create();

        await expect(wiring.manager.to("ada@example.test").queue({ subject: "Later", text: "body" }))
            .rejects.toBeInstanceOf(MailQueueUnavailableError);
        expect(wiring.pushes).toEqual([]);
    });
});
