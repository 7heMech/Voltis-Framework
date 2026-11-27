import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { Events } from "@voltis/modules/Events/Events";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import { MailClosedError } from "@voltis/modules/Mail/Errors/MailClosedError";
import { MailConfigInvalidError } from "@voltis/modules/Mail/Errors/MailConfigInvalidError";
import { MailConfigMissingError } from "@voltis/modules/Mail/Errors/MailConfigMissingError";
import { MailQueueUnavailableError } from "@voltis/modules/Mail/Errors/MailQueueUnavailableError";
import { MailFailedEvent } from "@voltis/modules/Mail/Events/MailFailedEvent";
import { MailSentEvent } from "@voltis/modules/Mail/Events/MailSentEvent";
import { DeliverQueuedMailJob } from "@voltis/modules/Mail/FrameworkJobs/DeliverQueuedMailJob";
import { DeliverQueuedMailOnceJob } from "@voltis/modules/Mail/FrameworkJobs/DeliverQueuedMailOnceJob";
import { PruneMailHistoryJob } from "@voltis/modules/Mail/FrameworkJobs/PruneMailHistoryJob";
import { QueuedMailExceptionHandler } from "@voltis/modules/Mail/FrameworkJobs/QueuedMailExceptionHandler";
import { hasGlobalMailManager } from "@voltis/modules/Mail/Internal/GlobalMailManagerAccessor";
import { Mail } from "@voltis/modules/Mail/Mail";
import { MailFrameworkModule } from "@voltis/modules/Mail/MailFrameworkModule";
import { MailManager } from "@voltis/modules/Mail/MailManager";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { installTestConfigRepository } from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { installCapturingLogger, warningsCapturedBy } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { MailModuleBoot } from "@voltis/modules/Testing/Internal/Mail/MailModuleBoot";
import type { MailModuleConfigTrees } from "@voltis/modules/Testing/Internal/Mail/MailModuleBoot";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * The Mail framework module through an application's life: what
 * `register()` builds and refuses, what `boot()` checks, registers and
 * warns of, and what `shutdown()` closes.
 *
 * A mistake in `config/mail.ts` fails the boot, never the first mail. The
 * jobs that deliver queued mail are registered whenever the application
 * has a queue, whatever the mail config says, so a mail queued before a
 * setting changed still finds its job. The prune of the mail history is
 * scheduled only where a worker can run it.
 */

const LOG_MAILER = { default: "log", from: { address: "hello@example.test" }, mailers: { log: { driver: "log" } } } as const;

const HISTORY_ON = { ...LOG_MAILER, history: { enabled: true } } as const;

const SYNC_AND_DATABASE_QUEUES = {
    sync: { driver: "sync" },
    database: { driver: "database", connection: "primary" },
    reports: { driver: "database", connection: "archive" },
} as const;

/** What a boot is given: each part of the config tree, and which other modules the application has. */
type BootSetup = {
    readonly mail?: Readonly<Record<string, unknown>> | undefined;
    readonly app?: Readonly<Record<string, unknown>>;
    readonly queue?: Readonly<Record<string, unknown>>;
    readonly database?: Readonly<Record<string, unknown>>;
    readonly withEvents?: boolean;
    readonly withQueue?: boolean;
    readonly withDatabase?: boolean;
};

/** An application whose modules have registered and whose Mail module has booted. */
type BootedMail = {
    readonly container: ServiceContainer;
    readonly mailModule: MailFrameworkModule;
    readonly mail: MailManager;
};

let configRepository: ConfigRepository;

let logTransport: CapturingTransport;

let restoreLogger: () => void = () => undefined;

const fakeDatabases: FakeDatabase[] = [];

/**
 * The config trees `setup` describes, over this suite's defaults: the
 * `log` mailer, the history off, and three queue connections. A setup
 * that names `mail` as `undefined` has no `mail` tree at all.
 */
function configTreesOf(setup: BootSetup): MailModuleConfigTrees
{
    const leavesMailConfigOut = Object.hasOwn(setup, "mail") && setup.mail === undefined;

    return {
        queue: setup.queue ?? { default: "database", connections: SYNC_AND_DATABASE_QUEUES },
        mail: leavesMailConfigOut ? null : setup.mail ?? LOG_MAILER,
        ...(setup.app === undefined ? {} : { app: setup.app }),
        ...(setup.database === undefined ? {} : { database: setup.database }),
    };
}

/** Installs the config trees `setup` describes, for a case that runs the module's `register()` itself. */
function installConfig(setup: BootSetup): void
{
    MailModuleBoot.installConfig(configRepository, configTreesOf(setup));
}

/**
 * The container the modules before Mail leave their services on: a
 * database's, with two connections, `primary` and `archive`, or an empty
 * one when the setup has no database.
 */
function containerFor(setup: BootSetup): ServiceContainer
{
    if (setup.withDatabase === false)
    {
        return createTestServiceContainer();
    }

    const fakeDatabase = FakeDatabase.create({
        extraConnections: { archive: { driver: "postgres", host: "archive.internal", database: "archive_db", username: "app_user" } },
    });

    fakeDatabases.push(fakeDatabase);

    return fakeDatabase.container;
}

/** Registers the modules an application with `setup` has, in their framework order, and boots the Mail module. */
async function bootMail(setup: BootSetup = {}, mailModule: MailFrameworkModule = new MailFrameworkModule()): Promise<BootedMail>
{
    return await MailModuleBoot.boot(configRepository, {
        ...configTreesOf(setup),
        container: containerFor(setup),
        mailModule: mailModule,
        ...(setup.withEvents === undefined ? {} : { withEvents: setup.withEvents }),
        ...(setup.withQueue === undefined ? {} : { withQueue: setup.withQueue }),
    });
}

/** The refusal booting with `setup` meets. */
async function bootRefusal(setup: BootSetup): Promise<MailConfigInvalidError>
{
    return await FailureCapture.rejection(async () => await bootMail(setup), MailConfigInvalidError);
}

/**
 * The connection, job, zone and declaring module of each entry the boot
 * scheduled for the mail history's prune, once schedule registration
 * closes. The Queue module's own prune of finished jobs is scheduled
 * beside it, and left out.
 */
async function scheduledHistoryPrunes(container: ServiceContainer): Promise<readonly (readonly unknown[])[]>
{
    const queueManager = await container.resolve(QueueManager);

    queueManager.openScheduleRegistration().close();

    return ["sync", "database", "reports"].flatMap((connectionName) => queueManager.scheduleEntriesFor(connectionName)
        .filter((entry) => entry.work.classKey === "voltis#PruneMailHistoryJob")
        .map((entry) => [
            entry.work.options.connection,
            entry.work.classKey,
            entry.occurrences.timeZone,
            entry.declaredBy,
        ]));
}

/** The keys the application's framework job registry holds for the Mail module's three jobs. */
async function mailJobKeysIn(container: ServiceContainer): Promise<readonly (string | null)[]>
{
    const frameworkJobs = await container.resolve(FrameworkJobRegistry);

    return [DeliverQueuedMailJob, DeliverQueuedMailOnceJob, PruneMailHistoryJob].map((jobClass) => frameworkJobs.keyOf(jobClass));
}

beforeEach(() =>
{
    const capture = installCapturingLogger();

    logTransport = capture.transport;
    restoreLogger = capture.restore;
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

describe("MailFrameworkModule — register()", () =>
{
    test("builds one manager, registers it under its type name, and binds it to the Mail facade", async () =>
    {
        const { container, mail } = await bootMail();

        expect(mail).toBeInstanceOf(MailManager);
        expect(await container.resolve<MailManager>("MailManager")).toBe(mail);
        expect(Mail.current()).toBe(mail);
    });

    test("a tree missing a required key fails the boot naming that key, before anything is registered or bound", () =>
    {
        for (const [mailTree, missingKey] of [
            [undefined, "mail.default"],
            [{ mailers: { log: { driver: "log" } } }, "mail.default"],
            [{ default: "log" }, "mail.mailers"],
        ] as const)
        {
            installConfig({ mail: mailTree });

            const container = createTestServiceContainer();
            const refusal = FailureCapture.thrown(() => new MailFrameworkModule().register(container), MailConfigMissingError);

            expect([missingKey, refusal.missingKey]).toEqual([missingKey, missingKey]);
            expect(refusal.message).toContain(`Required Mail config key '${missingKey}' is not set.`);
            expect(container.has(MailManager as unknown as ServiceConstructor<MailManager>)).toBe(false);
            expect(hasGlobalMailManager()).toBe(false);
            configRepository = installTestConfigRepository();
        }
    });

    test("a setting outside its domain fails the boot through the validator, naming the setting", () =>
    {
        installConfig({ mail: { ...LOG_MAILER, default: "postmark" } });

        const refusal = FailureCapture.thrown(() => new MailFrameworkModule().register(createTestServiceContainer()), MailConfigInvalidError);

        expect(refusal.configKeyPath).toBe("mail.default");
        expect(hasGlobalMailManager()).toBe(false);
    });

    test("app.url reaches the manager: with no mail.from, a mail's id is made on its host", async () =>
    {
        const { mail } = await bootMail({
            app: { environment: "local", url: "https://shop.example.test:8443/base" },
            mail: { default: "log", mailers: { log: { driver: "log" } } },
        });
        const driver = await MailModuleBoot.giveInMemoryDriver(mail, "log");

        await mail.to("ada@example.test").send({ subject: "Id on the app's host", text: "body", from: "sender@elsewhere.example.test" });

        expect(driver.sentMails[0]?.messageId).toEndWith("@shop.example.test>");
    });

    test("with the Events module, both mail events reach a listener an application registered", async () =>
    {
        const heard: string[] = [];

        await MailModuleBoot.register(configRepository, { ...configTreesOf({}), container: containerFor({}), withQueue: false });

        const registrationWindow = Events.current().openRegistration();
        const events = registrationWindow.registrarFor("modules/Orders/OrdersModule.ts");

        events.listen(MailSentEvent, (event) =>
        {
            heard.push(`sent: ${event.subject}`);
        });
        events.listen(MailFailedEvent, (event) =>
        {
            heard.push(`failed: ${event.reason}`);
        });
        registrationWindow.close();

        const mail = Mail.current();
        const driver = await MailModuleBoot.giveInMemoryDriver(mail, "log");

        await mail.to("ada@example.test").send({ subject: "Heard by the app", text: "body" });
        driver.failNextSendWith(new Error("the driver broke"));
        await FailureCapture.rejection(async () => await mail.to("ada@example.test").send({ subject: "Not sent", text: "body" }));

        expect(heard).toEqual(["sent: Heard by the app", "failed: error"]);
    });

    test("in a kernel with no Events module, the module registers and a mail is sent, its events reaching nobody", async () =>
    {
        const { mail } = await bootMail({ withEvents: false, withQueue: false, withDatabase: false });
        const driver = await MailModuleBoot.giveInMemoryDriver(mail, "log");

        await mail.to("ada@example.test").send({ subject: "With no Events module", text: "body" });

        expect(driver.sentMails.map((sentMail) => sentMail.subject)).toEqual(["With no Events module"]);
    });
});

describe("MailFrameworkModule — boot() requires the connection the mail history is kept on", () =>
{
    test("with the history on and a default database connection, the boot passes", async () =>
    {
        const { mail } = await bootMail({ mail: HISTORY_ON });

        expect(mail.keepsHistory).toBe(true);
    });

    test("a mail.history.connection config/database.ts does not declare is refused, listing the ones it does", async () =>
    {
        const refusal = await bootRefusal({ mail: { ...LOG_MAILER, history: { enabled: true, connection: "reporting" } } });

        expect(refusal.configKeyPath).toBe("mail.history.connection");
        expect(refusal.message).toContain("names 'reporting', which config/database.ts does not declare. It declares: primary, archive.");
    });

    test("a database.default config/database.ts does not declare is refused, naming database.default", async () =>
    {
        const refusal = await bootRefusal({ mail: HISTORY_ON, database: { default: "missing" } });

        expect(refusal.configKeyPath).toBe("database.default");
        expect(refusal.message).toContain("names 'missing', which config/database.ts does not declare.");
    });

    test("no connection named anywhere is refused, telling the app to name one or turn the history off", async () =>
    {
        const refusal = await bootRefusal({ mail: HISTORY_ON, database: { default: null } });

        expect(refusal.configKeyPath).toBe("mail.history.enabled");
        expect(refusal.message).toContain("Name a connection in mail.history.connection, or set mail.history.enabled to false.");
    });

    test("an app with no Database module declares no connection, so the history is refused there too", async () =>
    {
        const refusal = await bootRefusal({ mail: HISTORY_ON, withDatabase: false });

        expect(refusal.message).toContain("It declares: (none).");
    });

    test("a named history connection that is declared passes, whatever database.default says", async () =>
    {
        const { mail } = await bootMail({
            mail: { ...LOG_MAILER, history: { enabled: true, connection: "archive" } },
            database: { default: null },
        });

        expect(mail.keepsHistory).toBe(true);
    });

    test("with the history off, none of that is checked: an app with no database boots", async () =>
    {
        const { mail } = await bootMail({ withDatabase: false, database: { default: null } });

        expect(mail.keepsHistory).toBe(false);
    });
});

describe("MailFrameworkModule — boot() registers the jobs that deliver queued mail", () =>
{
    test("both delivery jobs, their exception handler and the prune are registered as framework classes, each under its own key", async () =>
    {
        const { container } = await bootMail();

        expect(await mailJobKeysIn(container)).toEqual([
            "voltis#DeliverQueuedMailJob",
            "voltis#DeliverQueuedMailOnceJob",
            "voltis#PruneMailHistoryJob",
        ]);
        expect(await container.resolve(DeliverQueuedMailJob as unknown as ServiceConstructor<DeliverQueuedMailJob>)).toBeInstanceOf(DeliverQueuedMailJob);
        expect(await container.resolve(DeliverQueuedMailOnceJob as unknown as ServiceConstructor<DeliverQueuedMailOnceJob>)).toBeInstanceOf(DeliverQueuedMailOnceJob);
        expect(await container.resolve(QueuedMailExceptionHandler)).toBeInstanceOf(QueuedMailExceptionHandler);
    });

    test("a delivery job is built afresh for each attempt, never shared", async () =>
    {
        const { container } = await bootMail();
        const jobToken = DeliverQueuedMailJob as unknown as ServiceConstructor<DeliverQueuedMailJob>;

        expect(await container.resolve(jobToken)).not.toBe(await container.resolve(jobToken));
    });

    test("they are registered whatever the config says: on a sync default connection, and with the history on or off", async () =>
    {
        for (const setup of [
            { queue: { default: "sync", connections: SYNC_AND_DATABASE_QUEUES } },
            { mail: HISTORY_ON },
            { mail: { ...LOG_MAILER, queue: { connection: "reports", maxAttempts: 5 } } },
        ] as const)
        {
            const { container } = await bootMail(setup);

            expect(await mailJobKeysIn(container)).toEqual([
                "voltis#DeliverQueuedMailJob",
                "voltis#DeliverQueuedMailOnceJob",
                "voltis#PruneMailHistoryJob",
            ]);
            configRepository = installTestConfigRepository();
        }
    });

    test("an app with no Queue module registers none of them, and queue() is refused there while send() still works", async () =>
    {
        const { container, mail } = await bootMail({ withQueue: false });
        const driver = await MailModuleBoot.giveInMemoryDriver(mail, "log");

        const refusal = await FailureCapture.rejection(
            async () => await mail.to("ada@example.test").queue({ subject: "Later", text: "body" }),
            MailQueueUnavailableError
        );

        await mail.to("ada@example.test").send({ subject: "Now", text: "body" });

        expect(refusal.message).toContain("this application has no Queue module");
        expect(container.has(FrameworkJobRegistry)).toBe(false);
        expect(container.has(DeliverQueuedMailJob as unknown as ServiceConstructor<DeliverQueuedMailJob>)).toBe(false);
        expect(container.has(DeliverQueuedMailOnceJob as unknown as ServiceConstructor<DeliverQueuedMailOnceJob>)).toBe(false);
        expect(container.has(PruneMailHistoryJob as unknown as ServiceConstructor<PruneMailHistoryJob>)).toBe(false);
        expect(container.has(QueuedMailExceptionHandler)).toBe(false);
        expect(driver.sentMails.map((sentMail) => sentMail.subject)).toEqual(["Now"]);
    });
});

describe("MailFrameworkModule — boot() schedules the prune of the mail history", () =>
{
    test("with the history on and a database default queue connection, it is scheduled hourly in UTC, once, on that connection", async () =>
    {
        const { container } = await bootMail({ mail: HISTORY_ON });

        expect(await scheduledHistoryPrunes(container)).toEqual([["database", "voltis#PruneMailHistoryJob", "UTC", "The Mail framework module"]]);
    });

    test("mail.history.prune.queueConnection names the connection it is scheduled on, in place of the default", async () =>
    {
        const { container } = await bootMail({ mail: { ...LOG_MAILER, history: { enabled: true, prune: { queueConnection: "reports" } } } });

        expect((await scheduledHistoryPrunes(container)).map(([connectionName]) => connectionName)).toEqual(["reports"]);
    });

    test("on a sync connection, where no worker could run a schedule, it is registered and not scheduled", async () =>
    {
        const { container } = await bootMail({ mail: HISTORY_ON, queue: { default: "sync", connections: SYNC_AND_DATABASE_QUEUES } });

        expect((await mailJobKeysIn(container))[2]).toBe("voltis#PruneMailHistoryJob");
        expect(await scheduledHistoryPrunes(container)).toEqual([]);
    });

    test("with the history off, it is registered, so a run queued before it was turned off still finds its class, and not scheduled", async () =>
    {
        const { container } = await bootMail();

        expect((await mailJobKeysIn(container))[2]).toBe("voltis#PruneMailHistoryJob");
        expect(await scheduledHistoryPrunes(container)).toEqual([]);
    });

    test("a prune connection config/queue.ts does not declare fails the boot, listing the ones it does", async () =>
    {
        const refusal = await bootRefusal({ mail: { ...LOG_MAILER, history: { enabled: true, prune: { queueConnection: "nightly" } } } });

        expect(refusal.configKeyPath).toBe("mail.history.prune.queueConnection");
        expect(refusal.message).toContain("names 'nightly', which config/queue.ts does not declare. It declares: sync, database, reports.");
    });

    test("with the history off, an undeclared prune connection is not checked, since nothing is scheduled on it", async () =>
    {
        const { container } = await bootMail({ mail: { ...LOG_MAILER, history: { enabled: false, prune: { queueConnection: "nightly" } } } });

        expect(await scheduledHistoryPrunes(container)).toEqual([]);
    });
});

describe("MailFrameworkModule — boot() checks the connection queued mail goes on", () =>
{
    test("a mail.queue.connection config/queue.ts does not declare fails the boot, listing the ones it does, since every queue() naming none would be refused", async () =>
    {
        const refusal = await bootRefusal({ mail: { ...LOG_MAILER, queue: { connection: "nightly" } } });

        expect(refusal.configKeyPath).toBe("mail.queue.connection");
        expect(refusal.message).toContain("names 'nightly', which config/queue.ts does not declare. It declares: sync, database, reports.");
    });

    test("a mail.queue.connection config/queue.ts declares boots", async () =>
    {
        const { container } = await bootMail({ mail: { ...LOG_MAILER, queue: { connection: "reports" } } });

        expect(container.has(MailManager as unknown as ServiceConstructor<MailManager>)).toBe(true);
    });
});

describe("MailFrameworkModule — boot() warns of settings that are a mistake in production", () =>
{
    test("in production, a default mailer on the log driver is warned of, since no mail leaves the server", async () =>
    {
        await bootMail({ app: { environment: "production", url: "https://app.example.test" } });

        expect((await warningsCapturedBy(logTransport)).map((warning) => warning.message)).toEqual([
            "The default mailer, 'log', uses the 'log' driver, so no mail leaves this server: each one is written to the " +
            "log, with its links. Set MAIL_MAILER to a mailer that sends.",
        ]);
    });

    test("in production, each SMTP mailer with no encryption is warned of by name, and one with encryption is not", async () =>
    {
        await bootMail({
            app: { environment: "production", url: "https://app.example.test" },
            mail: {
                default: "secure",
                from: { address: "hello@example.test" },
                mailers: {
                    secure: { driver: "smtp", host: "smtp.example.test" },
                    internal: { driver: "smtp", host: "relay.internal", encryption: "none" },
                    legacy: { driver: "smtp", host: "old.internal", encryption: "none" },
                    wrapped: { driver: "smtp", host: "smtps.example.test", encryption: "tls" },
                },
            },
        });

        expect((await warningsCapturedBy(logTransport)).map((warning) => warning.message)).toEqual([
            "The mailer 'internal' reaches its mail server with no encryption (encryption: 'none'), so mail and the " +
            "login cross the network in plain text. Use 'starttls' or 'tls'.",
            "The mailer 'legacy' reaches its mail server with no encryption (encryption: 'none'), so mail and the " +
            "login cross the network in plain text. Use 'starttls' or 'tls'.",
        ]);
    });

    test("a log mailer that is declared but is not the default is not warned of", async () =>
    {
        await bootMail({
            app: { environment: "production", url: "https://app.example.test" },
            mail: {
                default: "smtp",
                from: { address: "hello@example.test" },
                mailers: { smtp: { driver: "smtp", host: "smtp.example.test" }, log: { driver: "log" } },
            },
        });

        expect(await warningsCapturedBy(logTransport)).toEqual([]);
    });

    test("outside production, neither setting is warned of", async () =>
    {
        for (const environment of ["local", "development", "staging"])
        {
            await bootMail({
                app: { environment: environment, url: "https://app.example.test" },
                mail: {
                    default: "log",
                    from: { address: "hello@example.test" },
                    mailers: { log: { driver: "log" }, internal: { driver: "smtp", host: "relay.internal", encryption: "none" } },
                },
            });
            configRepository = installTestConfigRepository();
        }

        expect(await warningsCapturedBy(logTransport)).toEqual([]);
    });
});

describe("MailFrameworkModule — shutdown()", () =>
{
    test("closes the drivers that were built, after which a send is refused", async () =>
    {
        const { container, mailModule, mail } = await bootMail();
        const driver = await MailModuleBoot.giveInMemoryDriver(mail, "log");

        await mail.to("ada@example.test").send({ subject: "Before shutdown", text: "body" });
        await mailModule.shutdown(container);

        const refusal = await FailureCapture.rejection(
            async () => await mail.to("ada@example.test").send({ subject: "After shutdown", text: "body" }),
            MailClosedError
        );

        expect(driver.timesClosed).toBe(1);
        expect(refusal.message).toContain("the application is shutting down");
        expect(driver.sentMails.map((sentMail) => sentMail.subject)).toEqual(["Before shutdown"]);
    });

    test("on a container the module never registered on, as after a register() that failed, it does nothing", async () =>
    {
        await new MailFrameworkModule().shutdown(createTestServiceContainer());

        expect(hasGlobalMailManager()).toBe(false);
    });
});

describe("MailFrameworkModule — two boots in one process", () =>
{
    test("one module instance gives each boot a manager and jobs of its own, and shutting one down leaves the other sending", async () =>
    {
        const mailModule = new MailFrameworkModule();
        const first = await bootMail({}, mailModule);
        const firstDriver = await MailModuleBoot.giveInMemoryDriver(first.mail, "log");

        configRepository = installTestConfigRepository();

        const second = await bootMail({}, mailModule);
        const secondDriver = await MailModuleBoot.giveInMemoryDriver(second.mail, "log");

        await mailModule.shutdown(first.container);
        await second.mail.to("ada@example.test").send({ subject: "From the second boot", text: "body" });

        expect(second.mail).not.toBe(first.mail);
        expect(await second.container.resolve(FrameworkJobRegistry)).not.toBe(await first.container.resolve(FrameworkJobRegistry));
        expect(await mailJobKeysIn(first.container)).toEqual(await mailJobKeysIn(second.container));
        expect([firstDriver.timesClosed, secondDriver.timesClosed]).toEqual([1, 0]);
        expect(secondDriver.sentMails.map((sentMail) => sentMail.subject)).toEqual(["From the second boot"]);
        await FailureCapture.rejection(
            async () => await first.mail.to("ada@example.test").send({ subject: "From the first boot", text: "body" }),
            MailClosedError
        );
    });
});
