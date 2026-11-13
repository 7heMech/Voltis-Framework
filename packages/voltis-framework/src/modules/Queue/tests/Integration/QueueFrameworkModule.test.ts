import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { Job } from "@voltis/modules/Application/Job";
import type { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Lifetime } from "@voltis/modules/Container/Types/Lifetime";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { RequestOwnedObjectError } from "@voltis/modules/Database/Errors/RequestOwnedObjectError";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { EventDispatcherWiringError } from "@voltis/modules/Events/Errors/EventDispatcherWiringError";
import { EventPayloadError } from "@voltis/modules/Events/Errors/EventPayloadError";
import { ListenerRegistrationError } from "@voltis/modules/Events/Errors/ListenerRegistrationError";
import { Events } from "@voltis/modules/Events/Events";
import { EventsFrameworkModule } from "@voltis/modules/Events/EventsFrameworkModule";
import { InvalidJobClassError } from "@voltis/modules/Job/Errors/InvalidJobClassError";
import { JobPayloadError } from "@voltis/modules/Job/Errors/JobPayloadError";
import type { JobExceptionHandlerMapping } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import { FrameworkJobQueue } from "@voltis/modules/Queue/FrameworkJobs/FrameworkJobQueue";
import type { QueueConfigShape } from "@voltis/modules/Queue/Config/QueueConfig";
import { QueueClosedError } from "@voltis/modules/Queue/Errors/QueueClosedError";
import { QueueConfigInvalidError } from "@voltis/modules/Queue/Errors/QueueConfigInvalidError";
import { QueueConfigMissingError } from "@voltis/modules/Queue/Errors/QueueConfigMissingError";
import { QueueWiringError } from "@voltis/modules/Queue/Errors/QueueWiringError";
import { getGlobalQueueManager, hasGlobalQueueManager } from "@voltis/modules/Queue/Internal/GlobalQueueManagerAccessor";
import { QueueFrameworkModule } from "@voltis/modules/Queue/QueueFrameworkModule";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { Queue } from "@voltis/modules/Queue/Queue";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { installTestConfigRepository } from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { ScannedFixtureTree } from "@voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { installCapturingLogger, recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";
import { InvoiceIssuedEvent } from "../fixtures/queue-manager-app/modules/Billing/Application/Events/InvoiceIssuedEvent";
import { RefundDeclinedException } from "../fixtures/queue-manager-app/modules/Billing/Application/Exceptions/RefundDeclinedException";
import { DeclinedRefundJobExceptionHandler } from "../fixtures/queue-manager-app/modules/Billing/Application/Jobs/Exceptions/DeclinedRefundJobExceptionHandler";
import { RebuildLedgerJob } from "../fixtures/queue-manager-app/modules/Billing/Application/Jobs/RebuildLedgerJob";
import { RefundPaymentJob } from "../fixtures/queue-manager-app/modules/Billing/Application/Jobs/RefundPaymentJob";
import { SendInvoiceJob } from "../fixtures/queue-manager-app/modules/Billing/Application/Jobs/SendInvoiceJob";
import type { SendInvoicePayload } from "../fixtures/queue-manager-app/modules/Billing/Application/Jobs/SendInvoiceJob";
import { auditInvoicesListenerClass } from "../fixtures/queue-manager-app/modules/Billing/Application/Listeners/AuditInvoices";
import { NotifyAccountsTeam } from "../fixtures/queue-manager-app/modules/Billing/Application/Listeners/NotifyAccountsTeam";
import { QueuedWorkLog } from "../fixtures/queue-manager-app/modules/Billing/Application/Services/QueuedWorkLog";

/**
 * `QueueFrameworkModule`, which wires the queue into a boot:
 *
 * - `register()` checks `config/queue.ts` before it builds anything,
 *   then builds this boot's `QueueManager`, publishes it on the `Queue`
 *   facade's slot before it registers it on the container, and connects
 *   it to the event dispatcher for deliveries to queued listeners;
 * - `boot()` connects the job runtime, built with the application's job
 *   exception handler mappings, and refuses a default connection on the
 *   database driver whose database connection `config/database.ts` does
 *   not declare;
 * - `shutdown()` closes this boot's manager.
 *
 * Through the booted modules, a row another request read is refused
 * where a job carrying it is queued, or an event carrying it is
 * dispatched, from an HTTP request's frame and a command's alike.
 *
 * The hooks run as the system kernel runs them, over a container from
 * the queue manager suite's scanned fixture. Where in the framework
 * module order the module sits is pinned in `FrameworkModulesOrder`, and
 * that every userland shutdown hook runs before the first framework
 * one, so an app's own teardown can still queue, in `ShutdownLifecycle`.
 */

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/queue-manager-app", import.meta.url));

const SYNC_ONLY_CONFIG: QueueConfigShape = {
    default: "sync",
    connections: {
        sync: { driver: "sync" },
    },
};

/** A default connection on the database driver, over the database connection `databaseConnectionName`. */
function databaseDefaultConfig(databaseConnectionName: string): QueueConfigShape
{
    return {
        default: "database",
        connections: {
            sync: { driver: "sync" },
            database: { driver: "database", connection: databaseConnectionName },
        },
    };
}

const DECLINED_REFUND_MAPPING: JobExceptionHandlerMapping = {
    exceptions: [RefundDeclinedException],
    handler: DeclinedRefundJobExceptionHandler,
};

/**
 * What `boot()` reads off the application, by the `Application` token:
 * the job kernel's exception handler mappings. Registered under that
 * token in place of a real `Application`, whose construction binds a
 * logger and the global application of its own.
 */
class ApplicationStandIn
{
    public jobExceptionHandlerMappings: readonly JobExceptionHandlerMapping[] = [];
}

/** One of the framework's own jobs, declared outside the scanned tree as the framework's are. */
class PurgeExportsJob extends Job
{
    public static override readonly displayName: string = "PurgeExportsJob";

    public async handle(): Promise<void>
    {
        QueuedWorkLog.record("PurgeExportsJob", this.payload);
    }
}

/** The reference the fake database's one invoice holds, which no refusal may name. */
const INVOICE_REFERENCE = "INV-SECRET-1";

const invoices = table("invoices", { id: idPrimaryKey(), reference: text() });

class InvoiceRepository extends TableRepository<typeof invoices>
{
    protected readonly table = invoices;
}

/** The channels application code queues jobs and dispatches events from. */
const CALLING_CHANNELS = [
    ["an HTTP request", RequestScopeChannel.HTTP],
    ["a command", RequestScopeChannel.CONSOLE],
] as const;

/** A payload of the shape the job declares, carrying a row in a field it does not declare. */
type PayloadCarryingRow = SendInvoicePayload & { readonly invoice: object };

let fixtureTree: ScannedFixtureTree;
let configRepository: ConfigRepository;
let logTransport: CapturingTransport;
const fakeDatabases: FakeDatabase[] = [];
const fakeOrmDatabases: FakeOrmDatabase[] = [];

/**
 * A row of `invoices` read through a fake database by a request of its
 * own, opened before the case's own request, so the row is another
 * request's there.
 */
async function invoiceReadByAnotherRequest(): Promise<object>
{
    fakeOrmDatabases.push(FakeOrmDatabase.bind().hold("invoices", [{ id: 1, reference: INVOICE_REFERENCE }]));

    return await runInTestRequestScope(async () => await new InvoiceRepository().findOrFail(1));
}

/**
 * A container over the fixture's scan with the Events module
 * registered, as it is before the Queue module in every boot, and the
 * application stand-in under its token.
 */
function bootContainer(jobExceptionHandlerMappings: readonly JobExceptionHandlerMapping[] = []): ServiceContainer
{
    const container = fixtureTree.createContainer();
    const application = new ApplicationStandIn();

    application.jobExceptionHandlerMappings = jobExceptionHandlerMappings;
    new EventsFrameworkModule().register(container);
    container.registerFrameworkSingleton(ApplicationStandIn, application, "Application");

    return container;
}

/** Sets the `queue.*` tree, and the `app.*` values the module reads beside it. */
function installQueueConfig(
    queueTree: unknown,
    appTree: Readonly<Record<string, unknown>> = { environment: "local" }
): void
{
    configRepository.set("app", appTree);

    if (queueTree !== undefined)
    {
        configRepository.set("queue", queueTree);
    }
}

/** Registers the module on `container`, then boots it, as the system kernel's two passes do. */
async function registerAndBoot(container: ServiceContainer, module: QueueFrameworkModule = new QueueFrameworkModule()): Promise<QueueManager>
{
    module.register(container);
    await module.boot(container);

    return await container.resolve(QueueManager);
}

/** Registers the Database module's manager, over the fake database, which declares `primary` only. */
function registerFakeDatabaseManager(container: ServiceContainer): FakeDatabase
{
    const fakeDatabase = FakeDatabase.create();

    fakeDatabases.push(fakeDatabase);

    // The container only uses the class as a lookup token, as the
    // Database module's own registration does.
    container.registerFrameworkSingleton(
        DatabaseManager as unknown as ServiceConstructor<DatabaseManager>,
        fakeDatabase.manager,
        "DatabaseManager"
    );

    return fakeDatabase;
}

/** Asserts that nothing of the module's was left behind on `container` or the facade's slot. */
function expectNothingPublished(container: ServiceContainer): void
{
    expect(hasGlobalQueueManager()).toBe(false);
    expect(container.has(QueueManager)).toBe(false);
    expect(container.has(FrameworkJobRegistry)).toBe(false);
}

beforeAll(async () =>
{
    fixtureTree = await ScannedFixtureTree.scan(FIXTURE_ROOT);
});

beforeEach(() =>
{
    logTransport = installCapturingLogger().transport;
    configRepository = installTestConfigRepository();
    QueuedWorkLog.clear();
});

afterEach(async () =>
{
    for (const fakeDatabase of fakeDatabases.splice(0))
    {
        await fakeDatabase.release();
    }

    for (const fakeOrmDatabase of fakeOrmDatabases.splice(0))
    {
        await fakeOrmDatabase.release();
    }

    resetFrameworkGlobals();
});

describe("register(): config/queue.ts is checked before anything is built", () =>
{
    test.each([
        ["no queue tree at all", undefined, "queue.default"],
        ["a queue tree with no connections", { default: "sync" }, "queue.connections"],
        ["a queue tree with connections and no default", { connections: { sync: { driver: "sync" } } }, "queue.default"],
    ])("%s fails the boot, naming the first required key that is missing, and publishes nothing", (_description, queueTree, missingKey) =>
    {
        const container = bootContainer();

        installQueueConfig(queueTree);

        const failure = FailureCapture.thrown(() => new QueueFrameworkModule().register(container), QueueConfigMissingError);

        expect(failure.missingKey).toBe(missingKey);
        expect(failure.message).toStartWith(`Required Queue config key '${missingKey}' is not set.`);
        expectNothingPublished(container);
    });

    test("a tree whose required keys are present but wrong fails the boot through the validator, and publishes nothing", () =>
    {
        const container = bootContainer();

        installQueueConfig({ default: "redis", connections: { sync: { driver: "sync" } } });

        const failure = FailureCapture.thrown(() => new QueueFrameworkModule().register(container), QueueConfigInvalidError);

        expect(failure.configKeyPath).toBe("queue.default");
        expectNothingPublished(container);

        // Nothing was connected to the dispatcher either, so a later
        // boot's manager can still connect to it.
        expect(() => Events.current().connectQueuedDelivery({
            requireQueueableListener: () => undefined,
            requireQueueableEvent: () => undefined,
            push: async () => undefined,
        })).not.toThrow();
    });
});

describe("register(): this boot's manager, on the facade's slot and the container", () =>
{
    test("the slot and the container hold one manager, registered as a singleton under its type name", async () =>
    {
        const container = bootContainer();

        installQueueConfig(SYNC_ONLY_CONFIG);
        new QueueFrameworkModule().register(container);

        const managerOnContainer = await container.resolve(QueueManager);

        expect(managerOnContainer).toBeInstanceOf(QueueManager);
        expect(getGlobalQueueManager()).toBe(managerOnContainer);
        expect(await container.resolve<QueueManager>("QueueManager")).toBe(managerOnContainer);
        expect(container.findRegisteredLifetime(QueueManager)).toBe(Lifetime.SINGLETON);
        expect(container.findRegisteredLifetime("FrameworkJobRegistry")).toBe(Lifetime.SINGLETON);
    });

    test("the slot is published before the container registration, so a later module can reach the facade from its own register()", () =>
    {
        const container = bootContainer();
        const slotStateAtRegistration: boolean[] = [];
        const registerFrameworkSingleton = container.registerFrameworkSingleton.bind(container);

        spyOn(container, "registerFrameworkSingleton").mockImplementation((constructor, instance, typeName) =>
        {
            if (typeName === "QueueManager")
            {
                slotStateAtRegistration.push(hasGlobalQueueManager() && getGlobalQueueManager() === instance);
            }

            return registerFrameworkSingleton(constructor, instance, typeName);
        });

        installQueueConfig(SYNC_ONLY_CONFIG);
        new QueueFrameworkModule().register(container);

        expect(slotStateAtRegistration).toEqual([true]);
    });

    test("one module instance serves every boot in the process, and each boot gets a manager of its own", async () =>
    {
        const module = new QueueFrameworkModule();

        installQueueConfig(SYNC_ONLY_CONFIG);

        // Each boot registers the Events module before this one, as the
        // framework module order runs them.
        const firstContainer = bootContainer();

        module.register(firstContainer);

        const secondContainer = bootContainer();

        module.register(secondContainer);

        const firstManager = await firstContainer.resolve(QueueManager);
        const secondManager = await secondContainer.resolve(QueueManager);

        expect(firstManager).not.toBe(secondManager);
        expect(getGlobalQueueManager()).toBe(secondManager);
    });

    test("the manager's settings read app.environment: in production a sync connection's first job warns, and in any other environment none does", async () =>
    {
        for (const environment of ["production", "local", "Production"])
        {
            resetFrameworkGlobals();
            logTransport = installCapturingLogger().transport;
            configRepository = installTestConfigRepository();
            installQueueConfig(SYNC_ONLY_CONFIG, { environment: environment });

            const manager = await registerAndBoot(bootContainer());

            await manager.push(RebuildLedgerJob);

            const productionWarnings = (await recordsCapturedOnChannel(logTransport, "Queue"))
                .filter((record) => record.message.includes("uses the sync driver, so in production"));

            expect([environment, productionWarnings.length]).toEqual([environment, environment === "production" ? 1 : 0]);
        }
    });

    test("a schedule entry naming no zone is read in the app's own zone, app.timezone", async () =>
    {
        const container = bootContainer();

        installQueueConfig(SYNC_ONLY_CONFIG, { environment: "local", timezone: "Europe/London" });

        const manager = await registerAndBoot(container);
        const registration = manager.openScheduleRegistration();

        registration.scheduleFor("Billing").job(RebuildLedgerJob).dailyAt("09:00");
        registration.close();

        expect(manager.scheduleEntriesFor("sync").map((entry) => entry.occurrences.timeZone)).toEqual(["Europe/London"]);
    });
});

describe("register(): deliveries to queued listeners go through this boot's manager", () =>
{
    test("the dispatcher is connected to it once: a second connection is refused", () =>
    {
        const container = bootContainer();

        installQueueConfig(SYNC_ONLY_CONFIG);
        new QueueFrameworkModule().register(container);

        const failure = FailureCapture.thrown(() => Events.current().connectQueuedDelivery({
            requireQueueableListener: () => undefined,
            requireQueueableEvent: () => undefined,
            push: async () => undefined,
        }), EventDispatcherWiringError);

        expect(failure.reason).toBe("queued-delivery-already-connected");
    });

    test("a queued listener is checked against it as it is registered, its event as it is dispatched, and its delivery queued on it", async () =>
    {
        const container = bootContainer();

        installQueueConfig(SYNC_ONLY_CONFIG);
        await registerAndBoot(container);

        const inlineListenerRuns: string[] = [];
        const registration = Events.current().openRegistration();
        const billingEvents = registration.registrarFor("Billing");

        const unplaceableListener = FailureCapture.thrown(
            () => billingEvents.listen(InvoiceIssuedEvent, auditInvoicesListenerClass()),
            ListenerRegistrationError
        );

        billingEvents.listen(InvoiceIssuedEvent, async (event) =>
        {
            inlineListenerRuns.push(event.invoiceId);
        });
        billingEvents.listen(InvoiceIssuedEvent, NotifyAccountsTeam);
        registration.close();

        // An event the queue cannot carry is refused before the inline
        // listener, registered first, runs.
        await FailureCapture.rejection(
            async () => await Events.current().dispatch(new InvoiceIssuedEvent("inv-0", Number.NaN)),
            JobPayloadError
        );

        expect(inlineListenerRuns).toEqual([]);

        await Events.current().dispatch(new InvoiceIssuedEvent("inv-1001", 12_50));

        expect(unplaceableListener.reason).toBe("unqueueable-listener");
        expect(unplaceableListener.cause).toBeInstanceOf(InvalidJobClassError);
        expect(unplaceableListener.cause).toMatchObject({ className: "AuditInvoices", reason: "unexported", role: "listener" });
        expect(inlineListenerRuns).toEqual(["inv-1001"]);
        expect(QueuedWorkLog.runs.map((run) => [run.workName, run.context?.queue])).toEqual([["NotifyAccountsTeam", "notifications"]]);
    });
});

describe("through this boot's queue and dispatcher, a row another request read is refused where it would leave its request", () =>
{
    // Reading the row from the calling request would throw
    // RequestOwnedObjectError, naming nothing of the job or the event:
    // each refusal below is the queue's or the event system's own, so it
    // came before anything read the row.
    test("the row is refused when read from another request's frame, which is what the refusals below must come before", async () =>
    {
        const invoice = await invoiceReadByAnotherRequest();

        const refusal = await runInTestRequestScope(
            () => FailureCapture.thrown(() => (invoice as { readonly reference: string }).reference, RequestOwnedObjectError),
            { channel: RequestScopeChannel.HTTP }
        );

        expect(refusal.reason).toBe("other-request");
    });

    test.each(CALLING_CHANNELS)("a job queued from %s whose payload holds the row is refused at the push, naming where it sits, and the job never runs", async (_label, channel) =>
    {
        installQueueConfig(SYNC_ONLY_CONFIG);
        await registerAndBoot(bootContainer());

        const invoice = await invoiceReadByAnotherRequest();
        const payload: PayloadCarryingRow = { invoiceId: "inv-1001", amountPence: 12_50, invoice: invoice };

        const refusal = await runInTestRequestScope(
            async () => await FailureCapture.rejection(async () => await Queue.push(SendInvoiceJob, payload), JobPayloadError),
            { channel: channel }
        );

        expect(refusal).toMatchObject({ path: "payload.invoice", reason: "request-owned", kind: "job" });
        expect(refusal.message).not.toContain(INVOICE_REFERENCE);
        expect(QueuedWorkLog.runs).toEqual([]);
    });

    test.each(CALLING_CHANNELS)("an event dispatched from %s holding the row is refused at the dispatch, naming the field, before its inline or queued listener runs", async (_label, channel) =>
    {
        installQueueConfig(SYNC_ONLY_CONFIG);
        await registerAndBoot(bootContainer());

        const inlineListenerRuns: string[] = [];
        const registration = Events.current().openRegistration();

        registration.registrarFor("Billing").listen(InvoiceIssuedEvent, async (event) =>
        {
            inlineListenerRuns.push(event.invoiceId);
        });
        registration.registrarFor("Billing").listen(InvoiceIssuedEvent, NotifyAccountsTeam);
        registration.close();

        const invoice = await invoiceReadByAnotherRequest();
        const event = Object.assign(new InvoiceIssuedEvent("inv-1001", 12_50), { invoice: invoice });

        const refusal = await runInTestRequestScope(
            async () => await FailureCapture.rejection(async () => await Events.current().dispatch(event), EventPayloadError),
            { channel: channel }
        );

        expect(refusal).toMatchObject({ eventName: "InvoiceIssuedEvent", fieldPath: "invoice" });
        expect(refusal.message).not.toContain(INVOICE_REFERENCE);
        expect(inlineListenerRuns).toEqual([]);
        expect(QueuedWorkLog.runs).toEqual([]);
    });
});

describe("boot(): the job runtime", () =>
{
    test("register() alone connects no job runtime: a sync push is refused until boot() has run", async () =>
    {
        const container = bootContainer();
        const module = new QueueFrameworkModule();

        installQueueConfig(SYNC_ONLY_CONFIG);
        module.register(container);

        const manager = await container.resolve(QueueManager);
        const failure = await FailureCapture.rejection(async () => await manager.push(RebuildLedgerJob), QueueWiringError);

        expect(failure.reason).toBe("job-kernel-not-connected");

        await module.boot(container);
        await manager.push(RebuildLedgerJob);

        expect(QueuedWorkLog.runs.map((run) => run.workName)).toEqual(["RebuildLedgerJob"]);
    });

    test("the runtime decides a job's failure with the application's job exception handler mappings", async () =>
    {
        installQueueConfig(SYNC_ONLY_CONFIG);

        const mappedManager = await registerAndBoot(bootContainer([DECLINED_REFUND_MAPPING]));

        // The mapped handler drops the declined refund, so the caller
        // of a sync push hears no failure.
        await mappedManager.push(RefundPaymentJob, { refundId: "rf-1" });

        resetFrameworkGlobals();
        logTransport = installCapturingLogger().transport;
        configRepository = installTestConfigRepository();
        installQueueConfig(SYNC_ONLY_CONFIG);

        const unmappedManager = await registerAndBoot(bootContainer());
        const failure = await FailureCapture.rejection(
            async () => await unmappedManager.push(RefundPaymentJob, { refundId: "rf-2" }),
            RefundDeclinedException
        );

        expect(failure.message).toBe("The card issuer declined refund rf-2.");
    });

    test("register() takes the handle for the framework's own jobs and registers it under the framework's name, so the manager hands it out to nothing later", async () =>
    {
        const container = bootContainer();

        installQueueConfig(SYNC_ONLY_CONFIG);

        const manager = await registerAndBoot(container);
        const frameworkJobQueue = await container.resolve(FrameworkJobQueue);

        expect(frameworkJobQueue).toBeInstanceOf(FrameworkJobQueue);
        expect(await container.resolve(FrameworkJobQueue)).toBe(frameworkJobQueue);
        expect(FailureCapture.thrown(() => manager.connectFrameworkJobs(), QueueWiringError).reason).toBe("framework-jobs-already-connected");
    });

    test("the runtime finds the framework's own jobs in the registry this boot registered them in", async () =>
    {
        const container = bootContainer();

        installQueueConfig(SYNC_ONLY_CONFIG);

        await registerAndBoot(container);

        const frameworkJobs = await container.resolve(FrameworkJobRegistry);
        const frameworkJobQueue = await container.resolve(FrameworkJobQueue);

        container.registerFrameworkTransientFactory(PurgeExportsJob, () => new PurgeExportsJob(), "PurgeExportsJob");
        frameworkJobs.register(container, PurgeExportsJob, "PurgeExportsJob");

        await frameworkJobQueue.push(PurgeExportsJob);

        expect(QueuedWorkLog.runs.map((run) => [run.workName, run.context?.queue])).toEqual([["PurgeExportsJob", "voltis"]]);
    });
});

describe("boot(): a default connection on the database driver needs its database connection", () =>
{
    test("a database connection config/database.ts does not declare fails the boot, naming both and listing the declared ones", async () =>
    {
        const container = bootContainer();

        registerFakeDatabaseManager(container);
        installQueueConfig(databaseDefaultConfig("reporting"));

        const failure = await FailureCapture.rejection(async () => await registerAndBoot(container), QueueConfigInvalidError);

        expect(failure.configKeyPath).toBe("queue.connections.database.connection");
        expect(failure.message).toBe(
            "Queue config value 'queue.connections.database.connection' is invalid: names 'reporting', which " +
            "config/database.ts does not declare. It declares: primary. Fix it in your app's 'config/queue.ts' and reboot."
        );
    });

    test("the name is matched exactly: one differing only in case is not declared", async () =>
    {
        const container = bootContainer();

        registerFakeDatabaseManager(container);
        installQueueConfig(databaseDefaultConfig("Primary"));

        await FailureCapture.rejection(async () => await registerAndBoot(container), QueueConfigInvalidError);
    });

    test("an app with no Database module declares no database connection at all", async () =>
    {
        const container = bootContainer();

        installQueueConfig(databaseDefaultConfig("primary"));

        const failure = await FailureCapture.rejection(async () => await registerAndBoot(container), QueueConfigInvalidError);

        expect(failure.message).toContain("names 'primary', which config/database.ts does not declare. It declares: (none).");
    });

    test("a database connection config/database.ts declares boots", async () =>
    {
        const container = bootContainer();

        registerFakeDatabaseManager(container);
        installQueueConfig(databaseDefaultConfig("primary"));

        expect(await registerAndBoot(container)).toBeInstanceOf(QueueManager);
    });

    test("only the default is checked: an app with no database boots with a database connection beside its sync default", async () =>
    {
        const container = bootContainer();

        installQueueConfig({ ...databaseDefaultConfig("primary"), default: "sync" });

        const manager = await registerAndBoot(container);

        await manager.push(RebuildLedgerJob);

        expect(QueuedWorkLog.runs).toHaveLength(1);
    });
});

describe("shutdown(): this boot's queue closes", () =>
{
    test("work queued before the hook runs, as a userland shutdown hook's is, runs; every push after it is refused", async () =>
    {
        const container = bootContainer();
        const module = new QueueFrameworkModule();

        installQueueConfig(SYNC_ONLY_CONFIG);

        const manager = await registerAndBoot(container, module);

        await manager.push(RebuildLedgerJob);
        await module.shutdown(container);

        const failure = await FailureCapture.rejection(async () => await manager.push(RebuildLedgerJob), QueueClosedError);

        expect(failure.className).toBe("RebuildLedgerJob");
        expect(QueuedWorkLog.runs).toHaveLength(1);
    });

    test("it closes the manager of the container it is given, never another boot's", async () =>
    {
        const module = new QueueFrameworkModule();

        installQueueConfig(SYNC_ONLY_CONFIG);

        const firstContainer = bootContainer();
        const firstManager = await registerAndBoot(firstContainer, module);
        const secondManager = await registerAndBoot(bootContainer(), module);

        await module.shutdown(firstContainer);

        await FailureCapture.rejection(async () => await firstManager.push(RebuildLedgerJob), QueueClosedError);
        await secondManager.push(RebuildLedgerJob);

        expect(QueuedWorkLog.runs).toHaveLength(1);
    });

    test("a boot whose register() never built a manager shuts down with nothing to close", async () =>
    {
        const container = bootContainer();

        installQueueConfig(undefined);
        FailureCapture.thrown(() => new QueueFrameworkModule().register(container), QueueConfigMissingError);

        expect(await new QueueFrameworkModule().shutdown(container)).toBeUndefined();
    });
});
