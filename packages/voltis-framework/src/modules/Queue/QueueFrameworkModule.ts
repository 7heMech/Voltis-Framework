import { config } from "#voltis/modules/Config/Helpers/config";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";
import { Events } from "#voltis/modules/Events/Events";
import { FrameworkJobRegistry } from "#voltis/modules/Job/FrameworkJobRegistry";
import { JobKernel } from "#voltis/modules/Job/JobKernel";
import type { QueueConfigShape } from "#voltis/modules/Queue/Config/QueueConfig";
import { QueueConfigInvalidError } from "#voltis/modules/Queue/Errors/QueueConfigInvalidError";
import { QueueConfigMissingError } from "#voltis/modules/Queue/Errors/QueueConfigMissingError";
import { FrameworkJobQueue } from "#voltis/modules/Queue/FrameworkJobs/FrameworkJobQueue";
import { PruneFinishedJobsJob } from "#voltis/modules/Queue/FrameworkJobs/PruneFinishedJobsJob";
import { setGlobalQueueManager } from "#voltis/modules/Queue/Internal/GlobalQueueManagerAccessor";
import { QueueConfigValidator } from "#voltis/modules/Queue/Internal/QueueConfigValidator";
import { QueueManager } from "#voltis/modules/Queue/QueueManager";
import { QueueSettings } from "#voltis/modules/Queue/QueueSettings";
import type { Application } from "#voltis/modules/System/Application";
import { FrameworkModule } from "#voltis/modules/System/FrameworkModule";

/**
 * Config keys this module requires at boot, so a missing `config/queue.ts`
 * fails loud rather than quietly running every job inside its request.
 */
const REQUIRED_QUEUE_CONFIG_KEYS: readonly string[] = [
    "queue.default",
    "queue.connections",
];

/**
 * Wires the Queue module into the framework:
 *
 *   - `register()`  validates the `queue.*` tree, builds the singleton
 *                   `QueueManager`, publishes it on the `Queue` facade's slot,
 *                   registers it on the container, and connects it to the
 *                   event dispatcher, which queues each delivery to a
 *                   queued listener through it. It also takes the handle
 *                   for the framework's own jobs (`FrameworkJobQueue`),
 *                   registers it on the container, registers those jobs and
 *                   declares their schedules: the prune of finished jobs,
 *                   hourly.
 *
 *   - `boot()`      connects the job runtime, built with the job kernel's
 *                   exception handlers, and checks the default connection's
 *                   database connection exists, which needs the Database
 *                   module's manager.
 *
 *   - `shutdown()`  closes the manager. It runs before Database's in the
 *                   reverse pass, and after every userland hook, so an app's
 *                   own teardown can still queue.
 */
export class QueueFrameworkModule extends FrameworkModule
{
    // Names this module in shutdown diagnostics (a hung hook is reported
    // by displayName), which must survive minification.
    public static readonly displayName: string = "QueueFrameworkModule";

    public override register(container: ServiceContainer): void
    {
        for (const requiredKey of REQUIRED_QUEUE_CONFIG_KEYS)
        {
            if (config.has(requiredKey) === false)
            {
                throw new QueueConfigMissingError(requiredKey);
            }
        }

        const queueConfig = config.getOrFail<QueueConfigShape>("queue");

        QueueConfigValidator.validate(queueConfig);

        // Built here, not in a field: one module instance serves every boot
        // in the process, and each boot gets a manager of its own.
        const settings = QueueSettings.fromConfig(
            queueConfig,
            config.get<string>("app.environment") === "production",
            config.get<string>("app.timezone") ?? null
        );
        const frameworkJobs = new FrameworkJobRegistry();
        const manager = new QueueManager(settings, container, frameworkJobs);

        setGlobalQueueManager(manager);

        // The container only uses this class as a lookup token and never
        // calls `new` on it; the cast bridges the strict variance on the
        // constructor signature, as DatabaseManager's registration does.
        container.registerFrameworkSingleton(
            QueueManager as unknown as ServiceConstructor<QueueManager>,
            manager,
            "QueueManager"
        );

        container.registerFrameworkSingleton(FrameworkJobRegistry, frameworkJobs, "FrameworkJobRegistry");

        // Taken here, before any application code runs, so only framework
        // code can queue or schedule one of the framework's own jobs.
        const frameworkJobQueue = manager.connectFrameworkJobs();

        container.registerFrameworkSingleton(FrameworkJobQueue, frameworkJobQueue, "FrameworkJobQueue");

        QueueFrameworkModule.registerPruneJob(container, frameworkJobs, frameworkJobQueue, manager, settings, queueConfig);

        // The Events module registered before this one, so its facade is
        // bound here, and every events() hook runs after this, so a queued
        // listener is checked against this queue as it is registered.
        // Connecting a second time is refused.
        Events.current().connectQueuedDelivery({
            requireQueueableListener: (listenerClass) =>
            {
                manager.requireQueueableListener(listenerClass);
            },
            requireQueueableEvent: (event) =>
            {
                manager.requireQueueableEvent(event);
            },
            push: async (listenerClass, event) =>
            {
                await manager.pushListener(listenerClass, event);
            },
        });
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const manager = await container.resolve(QueueManager);

        // By the "Application" token, with its class imported as a type only:
        // importing it as a value would close a cycle through FrameworkModules.
        const application = await container.resolve<Application>("Application");

        manager.connectJobKernel(new JobKernel({
            serviceContainer: container,
            exceptionHandlers: application.jobExceptionHandlerMappings,
            frameworkJobs: await container.resolve(FrameworkJobRegistry),
        }));

        await QueueFrameworkModule.requireDatabaseOfDefaultConnection(container);
    }

    public override async shutdown(container: ServiceContainer): Promise<void>
    {
        if (container.has(QueueManager) === false)
        {
            return;
        }

        const manager = await container.resolve(QueueManager);

        manager.close();
    }

    /**
     * The framework's own prune of finished jobs: built by its factory, found
     * again on a worker by the key it is registered under, and scheduled
     * hourly on each database queue connection while finished jobs are
     * kept. It needs no payload: the connection it is queued on is the one
     * it prunes. An hour is the same in every zone, so the entry names UTC rather
     * than depend on the application's own.
     */
    private static registerPruneJob(
        container: ServiceContainer,
        frameworkJobs: FrameworkJobRegistry,
        frameworkJobQueue: FrameworkJobQueue,
        manager: QueueManager,
        settings: QueueSettings,
        queueConfig: QueueConfigShape
    ): void
    {
        // The container only uses this class as a lookup token and never
        // calls `new` on it; the cast bridges the strict variance on the
        // constructor signature.
        container.registerFrameworkTransientFactory(
            PruneFinishedJobsJob as unknown as ServiceConstructor<PruneFinishedJobsJob>,
            () => new PruneFinishedJobsJob(manager, settings),
            "PruneFinishedJobsJob"
        );

        frameworkJobs.register(container, PruneFinishedJobsJob, "PruneFinishedJobsJob");

        if (settings.keepsFinishedJobs === false)
        {
            return;
        }

        const schedule = frameworkJobQueue.schedule("The Queue framework module");

        for (const [connectionName, entry] of Object.entries(queueConfig.connections))
        {
            if (entry.driver === "database")
            {
                schedule
                    .job(PruneFinishedJobsJob, null, { connection: connectionName })
                    .hourly()
                    .timezone("UTC");
            }
        }
    }

    /**
     * Only the default connection is checked: an app with no database still
     * ships the `database` connection, unused, beside its default of `sync`.
     * A job that names it fails when it is queued.
     */
    private static async requireDatabaseOfDefaultConnection(container: ServiceContainer): Promise<void>
    {
        const queueConfig = config.getOrFail<QueueConfigShape>("queue");
        const connectionName = queueConfig.default;
        const entry = queueConfig.connections[connectionName];

        if (entry?.driver !== "database")
        {
            return;
        }

        const configuredNames = container.has(DatabaseManager)
            ? (await container.resolve(DatabaseManager)).configuredConnectionNames()
            : [];

        if (configuredNames.includes(entry.connection) === false)
        {
            throw new QueueConfigInvalidError(
                `queue.connections.${connectionName}.connection`,
                `names '${entry.connection}', which config/database.ts does not declare. It declares: ` +
                `${configuredNames.length === 0 ? "(none)" : configuredNames.join(", ")}.`
            );
        }
    }
}
