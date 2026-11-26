import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import { MailConfigMissingError } from "@voltis/modules/Mail/Errors/MailConfigMissingError";
import { MailQueueUnavailableError } from "@voltis/modules/Mail/Errors/MailQueueUnavailableError";
import { DeliverQueuedMailJob } from "@voltis/modules/Mail/FrameworkJobs/DeliverQueuedMailJob";
import { Mail } from "@voltis/modules/Mail/Mail";
import { MailFrameworkModule } from "@voltis/modules/Mail/MailFrameworkModule";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { installTestConfigRepository } from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { MailModuleBoot } from "@voltis/modules/Testing/Internal/Mail/MailModuleBoot";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * `MailModuleBoot` runs the real Mail framework module for the suites
 * that need it booted. These cases pin what those suites rely on: the
 * config trees it installs, the order the modules run in, the difference
 * between registering and booting, and the in-memory driver it hands out.
 */

let configRepository: ConfigRepository;

let restoreLogger: () => void = () => undefined;

const fakeDatabases: FakeDatabase[] = [];

/** A fake database's container, the database released after the case. */
function databaseContainer(): FakeDatabase["container"]
{
    const fakeDatabase = FakeDatabase.create();

    fakeDatabases.push(fakeDatabase);

    return fakeDatabase.container;
}

beforeEach(() =>
{
    restoreLogger = installCapturingLogger().restore;
    configRepository = installTestConfigRepository();
});

afterEach(async () =>
{
    for (const fakeDatabase of fakeDatabases.splice(0))
    {
        await fakeDatabase.release();
    }

    resetFrameworkGlobals();
    restoreLogger();
});

describe("MailModuleBoot — the config trees it installs", () =>
{
    test("with no tree named, each of the four is set to its default", () =>
    {
        MailModuleBoot.installConfig(configRepository);

        expect(configRepository.get<Readonly<Record<string, unknown>>>("app")).toEqual(MailModuleBoot.DEFAULT_APP_CONFIG);
        expect(configRepository.get<Readonly<Record<string, unknown>>>("database")).toEqual(MailModuleBoot.DEFAULT_DATABASE_CONFIG);
        expect(configRepository.get<Readonly<Record<string, unknown>>>("queue")).toEqual(MailModuleBoot.DEFAULT_QUEUE_CONFIG);
        expect(configRepository.get<Readonly<Record<string, unknown>>>("mail")).toEqual(MailModuleBoot.DEFAULT_MAIL_CONFIG);
    });

    test("a tree a case names replaces its default whole, and the others keep theirs", () =>
    {
        MailModuleBoot.installConfig(configRepository, { app: { environment: "production", url: "https://shop.example.test" } });

        expect(configRepository.get<Readonly<Record<string, unknown>>>("app")).toEqual({ environment: "production", url: "https://shop.example.test" });
        expect(configRepository.get<Readonly<Record<string, unknown>>>("mail")).toEqual(MailModuleBoot.DEFAULT_MAIL_CONFIG);
    });

    test("mail: null leaves the mail tree unset, so the module fails as it does with no config/mail.ts", async () =>
    {
        const refusal = await FailureCapture.rejection(
            async () => await MailModuleBoot.boot(configRepository, { container: createTestServiceContainer(), mail: null }),
            MailConfigMissingError
        );

        expect(configRepository.has("mail")).toBe(false);
        expect(refusal.missingKey).toBe("mail.default");
    });
});

describe("MailModuleBoot — registering and booting", () =>
{
    test("boot() returns the manager the container and the Mail facade both hold, with the delivery jobs registered", async () =>
    {
        const { container, mail } = await MailModuleBoot.boot(configRepository, { container: databaseContainer() });
        const frameworkJobs = await container.resolve(FrameworkJobRegistry);

        expect(Mail.current()).toBe(mail);
        expect(frameworkJobs.keyOf(DeliverQueuedMailJob)).toBe("voltis#DeliverQueuedMailJob");
    });

    test("register() stops before the boot: the manager is built, and no delivery job is registered yet", async () =>
    {
        const { container, mail } = await MailModuleBoot.register(configRepository, { container: databaseContainer() });
        const frameworkJobs = await container.resolve(FrameworkJobRegistry);

        expect(Mail.current()).toBe(mail);
        expect(frameworkJobs.keyOf(DeliverQueuedMailJob)).toBeNull();
    });

    test("withQueue: false leaves the Queue module out, so the booted module refuses queue()", async () =>
    {
        const { mail } = await MailModuleBoot.boot(configRepository, { container: createTestServiceContainer(), withQueue: false });

        await FailureCapture.rejection(
            async () => await mail.to("ada@example.test").queue({ subject: "Later", text: "body" }),
            MailQueueUnavailableError
        );
    });

    test("a module a case passes is the one that runs, and is handed back", async () =>
    {
        const mailModule = new MailFrameworkModule();
        const registered = await MailModuleBoot.register(configRepository, {
            container: createTestServiceContainer(),
            mailModule: mailModule,
            withQueue: false,
        });

        expect(registered.mailModule).toBe(mailModule);
    });
});

describe("MailModuleBoot — the in-memory driver", () =>
{
    test("giveInMemoryDriver() puts a driver in the mailer's place, so a mail the booted module sends is read from it", async () =>
    {
        const { mail } = await MailModuleBoot.boot(configRepository, { container: createTestServiceContainer(), withQueue: false });
        const driver = await MailModuleBoot.giveInMemoryDriver(mail, "log");

        await mail.to("ada@example.test").send({ subject: "Read from the driver", text: "body" });

        expect(driver.sentMails.map((sentMail) => sentMail.subject)).toEqual(["Read from the driver"]);
    });
});
