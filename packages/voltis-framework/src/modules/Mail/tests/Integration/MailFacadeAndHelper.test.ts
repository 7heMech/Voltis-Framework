import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import type { ConfigRepository } from "#voltis/modules/Config/ConfigRepository";
import { GlobalServiceNotBoundError } from "#voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { mail } from "#voltis/modules/Mail/Helpers/mail";
import { hasGlobalMailManager } from "#voltis/modules/Mail/Internal/GlobalMailManagerAccessor";
import { Mail } from "#voltis/modules/Mail/Mail";
import { MailManager } from "#voltis/modules/Mail/MailManager";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { installTestConfigRepository } from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { ScannedFixtureTree } from "#voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { InMemoryMailDriver } from "#voltis/modules/Testing/Internal/Mail/InMemoryMailDriver";
import { MailModuleBoot } from "#voltis/modules/Testing/Internal/Mail/MailModuleBoot";
import { MailTestWiring } from "#voltis/modules/Testing/Internal/Mail/MailTestWiring";
import { resetFrameworkGlobals } from "#voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";
import { SendingNotifier } from "../fixtures/mail-classes-app/modules/Sending/Application/Services/SendingNotifier";

/**
 * The three ways application code reaches the mail manager: the `Mail`
 * facade, the `mail()` helper, and a `MailManager` taken through a
 * constructor. All three reach the one instance the Mail module built at
 * boot, so a mail sent through any of them goes through the same mailers.
 * The facade reads the bound manager at each call, so a test can stand
 * another in with `Mail.bind()`, and before any is bound every read
 * fails, naming the surface that was read.
 */

const MAIL_CLASSES_APP_PATH: string = fileURLToPath(new URL("../fixtures/mail-classes-app", import.meta.url));

let mailClassesTree: ScannedFixtureTree;

let configRepository: ConfigRepository;

let restoreLogger: () => void = () => undefined;

/**
 * Registers the Mail module on a container of the scanned fixture, as a
 * boot registers it, its one mailer sending through an in-memory driver.
 */
async function registerMailModule(): Promise<{ readonly container: ServiceContainer; readonly driver: InMemoryMailDriver }>
{
    const container = mailClassesTree.createContainer();
    const { mail } = await MailModuleBoot.register(configRepository, { container: container, withEvents: false, withQueue: false });

    return { container: container, driver: await MailModuleBoot.giveInMemoryDriver(mail, "log") };
}

beforeAll(async () =>
{
    mailClassesTree = await ScannedFixtureTree.scan(MAIL_CLASSES_APP_PATH);
});

beforeEach(() =>
{
    restoreLogger = installCapturingLogger().restore;
    configRepository = installTestConfigRepository();
});

afterEach(() =>
{
    resetFrameworkGlobals();
    restoreLogger();
});

describe("Mail, mail() and an injected MailManager — one instance", () =>
{
    test("after the module registers, the facade, the helper, the container and a class's constructor all hold the same manager", async () =>
    {
        const { container } = await registerMailModule();
        const boundManager = Mail.current();
        const notifier = await container.resolve(SendingNotifier);

        expect(boundManager).toBeInstanceOf(MailManager);
        expect(mail()).toBe(boundManager);
        expect(await container.resolve(MailManager as unknown as ServiceConstructor<MailManager>)).toBe(boundManager);
        expect(await container.resolve<MailManager>("MailManager")).toBe(boundManager);
        expect(notifier.injectedManager).toBe(boundManager);
    });

    test("a mail sent through each of the three reaches the same mailer's driver", async () =>
    {
        const { container, driver } = await registerMailModule();
        const notifier = await container.resolve(SendingNotifier);

        await Mail.to("ada@example.test").send({ subject: "Through the facade", text: "body" });
        await mail().to("ada@example.test").send({ subject: "Through the helper", text: "body" });
        await notifier.notify("ada@example.test", "Through the constructor");
        await Mail.mailer("log").to("ada@example.test").send({ subject: "Through a named mailer", text: "body" });

        expect(driver.sentMails.map((sentMail) => sentMail.subject)).toEqual([
            "Through the facade",
            "Through the helper",
            "Through the constructor",
            "Through a named mailer",
        ]);
    });

    test("Mail.mailer() with no name is the default mailer, and with a name the mailer it names", async () =>
    {
        await registerMailModule();

        expect([Mail.mailer().name, Mail.mailer("log").name]).toEqual(["log", "log"]);
    });
});

describe("Mail.bind() — standing another manager in", () =>
{
    test("a manager a test binds is the one the facade and the helper then reach", async () =>
    {
        const wiring = await MailTestWiring.create();

        Mail.bind(wiring.manager);
        await Mail.to("ada@example.test").send({ subject: "Through the bound manager", text: "body" });

        expect(Mail.current()).toBe(wiring.manager);
        expect(mail()).toBe(wiring.manager);
        expect(wiring.driver().sentMails.map((sentMail) => sentMail.subject)).toEqual(["Through the bound manager"]);
    });

    test("the facade reads the bound manager at each call, so a later bind takes over at once", async () =>
    {
        const first = await MailTestWiring.create();
        const second = await MailTestWiring.create();

        Mail.bind(first.manager);
        await Mail.to("ada@example.test").send({ subject: "To the first", text: "body" });
        Mail.bind(second.manager);
        await Mail.to("ada@example.test").send({ subject: "To the second", text: "body" });
        await mail().to("ada@example.test").send({ subject: "Also to the second", text: "body" });

        expect(first.driver().sentMails.map((sentMail) => sentMail.subject)).toEqual(["To the first"]);
        expect(second.driver().sentMails.map((sentMail) => sentMail.subject)).toEqual(["To the second", "Also to the second"]);
    });

    test("a mail addressed before a rebind still goes through the manager it was addressed on", async () =>
    {
        const first = await MailTestWiring.create();
        const second = await MailTestWiring.create();

        Mail.bind(first.manager);

        const addressedOnTheFirst = Mail.to("ada@example.test");

        Mail.bind(second.manager);
        await addressedOnTheFirst.send({ subject: "Addressed before the rebind", text: "body" });

        expect(first.driver().sentMails.map((sentMail) => sentMail.subject)).toEqual(["Addressed before the rebind"]);
        expect(second.driver().sentMails).toEqual([]);
    });
});

describe("Mail and mail() — read before any manager is bound", () =>
{
    test("every read fails with GlobalServiceNotBoundError, naming the mail surface and what to check", () =>
    {
        const unboundReads: readonly (() => unknown)[] = [
            () => Mail.to("ada@example.test"),
            () => Mail.mailer(),
            () => Mail.current(),
            () => mail(),
        ];

        for (const readUnbound of unboundReads)
        {
            const refusal = FailureCapture.thrown(readUnbound, GlobalServiceNotBoundError);

            expect(refusal.serviceLabel).toBe("Mail.* / MailManager");
            expect(refusal.message).toBe(
                "Mail.* / MailManager was used before the Mail module finished its boot. Ensure the Application has " +
                "been instantiated (and 'config/mail.ts' exists) before reading any Mail.* method."
            );
        }
    });

    test("the framework's reset of its globals unbinds the manager, so one test's binding never reaches the next", async () =>
    {
        const wiring = await MailTestWiring.create();

        Mail.bind(wiring.manager);

        const wasBound = hasGlobalMailManager();

        resetFrameworkGlobals();

        expect([wasBound, hasGlobalMailManager()]).toEqual([true, false]);
        FailureCapture.thrown(() => mail(), GlobalServiceNotBoundError);
    });
});
