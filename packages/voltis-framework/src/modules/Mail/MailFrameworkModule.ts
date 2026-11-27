import { config } from "@voltis/modules/Config/Helpers/config";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { EventDispatcher } from "@voltis/modules/Events/EventDispatcher";
import { Events } from "@voltis/modules/Events/Events";
import { FrameworkEventDispatcher } from "@voltis/modules/Events/FrameworkEventDispatcher";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { MailConfigShape } from "@voltis/modules/Mail/Config/MailConfig";
import { MailDriverName } from "@voltis/modules/Mail/Enums/MailDriverName";
import { MailEncryption } from "@voltis/modules/Mail/Enums/MailEncryption";
import { MailConfigInvalidError } from "@voltis/modules/Mail/Errors/MailConfigInvalidError";
import { MailConfigMissingError } from "@voltis/modules/Mail/Errors/MailConfigMissingError";
import { DeliverQueuedMailJob } from "@voltis/modules/Mail/FrameworkJobs/DeliverQueuedMailJob";
import { DeliverQueuedMailOnceJob } from "@voltis/modules/Mail/FrameworkJobs/DeliverQueuedMailOnceJob";
import { PruneMailHistoryJob } from "@voltis/modules/Mail/FrameworkJobs/PruneMailHistoryJob";
import { QueuedMailExceptionHandler } from "@voltis/modules/Mail/FrameworkJobs/QueuedMailExceptionHandler";
import { MailHistory } from "@voltis/modules/Mail/History/MailHistory";
import { setGlobalMailManager } from "@voltis/modules/Mail/Internal/GlobalMailManagerAccessor";
import { MailConfigValidator } from "@voltis/modules/Mail/Internal/MailConfigValidator";
import { MailDispatcher } from "@voltis/modules/Mail/Internal/MailDispatcher";
import { MailOutcomeReporter } from "@voltis/modules/Mail/Internal/MailOutcomeReporter";
import { MailManager } from "@voltis/modules/Mail/MailManager";
import { MailSettings } from "@voltis/modules/Mail/MailSettings";
import type { QueueConfigShape } from "@voltis/modules/Queue/Config/QueueConfig";
import { FrameworkJobQueue } from "@voltis/modules/Queue/FrameworkJobs/FrameworkJobQueue";
import { FrameworkModule } from "@voltis/modules/System/FrameworkModule";

/**
 * Config keys this module requires at boot, so a missing `config/mail.ts`
 * fails loud rather than quietly sending mail through a mailer the app
 * never chose.
 */
const REQUIRED_MAIL_CONFIG_KEYS: readonly string[] = [
    "mail.default",
    "mail.mailers",
];

/**
 * Wires the Mail module into the framework:
 *
 *   - `register()`  validates the `mail.*` tree, builds the settings and
 *                   the `MailManager`, publishes the slot the `Mail`
 *                   facade reads, and registers the manager for
 *                   injection. It also takes the dispatcher the module's
 *                   own events go out through, which is handed out only
 *                   while framework modules register. Nothing here opens
 *                   a connection: a mailer's driver is built the first
 *                   time it sends.
 *
 *   - `boot()`      with the mail history on, requires the database
 *                   connection it is kept on. It registers the jobs that
 *                   deliver queued mail and the prune of the history,
 *                   and schedules that prune hourly while the history is
 *                   on. In production it warns about a default mailer
 *                   that sends nothing and about a mail server reached
 *                   with no encryption.
 *
 *   - `shutdown()`  closes the connections the mailers hold, after which
 *                   a send is refused. The module sits before Database
 *                   and Queue in the framework's module order, which
 *                   shutdown runs in reverse, so the queue has drained by
 *                   then, and a mail a job was still sending has gone.
 */
export class MailFrameworkModule extends FrameworkModule
{
    // Names this module in shutdown diagnostics (a hung hook is reported
    // by displayName), which must survive minification.
    public static readonly displayName: string = "MailFrameworkModule";

    public override register(container: ServiceContainer): void
    {
        for (const requiredKey of REQUIRED_MAIL_CONFIG_KEYS)
        {
            if (config.has(requiredKey) === false)
            {
                throw new MailConfigMissingError(requiredKey);
            }
        }

        const mailConfig = config.getOrFail<MailConfigShape>("mail");

        MailConfigValidator.validate(mailConfig);

        const settings = MailSettings.fromConfig(mailConfig, config<string | null>("app.url", null));
        // The Events module registered before this one, so its facade is
        // bound here, and this is the only time a framework event
        // dispatcher is handed out: the kernel closes that seam before any
        // application code loads. A kernel booted without the Events
        // module has no listeners, so its mail events go nowhere.
        const frameworkEvents = container.has(EventDispatcher)
            ? Events.current().connectFrameworkEvents()
            : FrameworkEventDispatcher.withoutDispatcher();
        const history = new MailHistory(container, settings);
        const manager = new MailManager(
            settings,
            new MailDispatcher(container, settings, new MailOutcomeReporter(frameworkEvents, history)),
            history
        );

        setGlobalMailManager(manager);

        // The container only uses this class as a lookup token and never
        // calls `new` on it; the cast bridges the strict variance on the
        // constructor signature.
        container.registerFrameworkSingleton(
            MailManager as unknown as ServiceConstructor<MailManager>,
            manager,
            "MailManager"
        );
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const settings = MailSettings.fromConfig(
            config.getOrFail<MailConfigShape>("mail"),
            config<string | null>("app.url", null)
        );

        if (settings.isHistoryEnabled)
        {
            await MailFrameworkModule.requireHistoryConnection(container, settings);
        }

        MailFrameworkModule.requireQueueConnection(container, settings);

        await MailFrameworkModule.registerDeliveryJobs(container);
        await MailFrameworkModule.registerPruneJob(container, settings);

        if (config<string>("app.environment", "development") === "production")
        {
            MailFrameworkModule.warnOfUnsafeProductionSettings(settings);
        }
    }

    public override async shutdown(container: ServiceContainer): Promise<void>
    {
        // Reached through the container this hook is given, never a
        // field: one instance of this module serves every boot in the
        // process.
        if (container.has(MailManager as unknown as ServiceConstructor<MailManager>) === false)
        {
            return;
        }

        await (await container.resolve(MailManager as unknown as ServiceConstructor<MailManager>)).close();
    }

    /**
     * The framework's own jobs that deliver queued mail, registered here
     * rather than in `register()` because the Queue module, whose
     * registry they go in, registers after this one. A kernel without
     * the Queue module has no registry, and `queue()` is refused there.
     *
     * They are registered whatever `config/mail.ts` says, so a mail
     * queued before a setting changed still finds its job. Their
     * exception handler is registered with them: it is a framework class
     * too, which only its own factory can build in a built app.
     */
    private static async registerDeliveryJobs(container: ServiceContainer): Promise<void>
    {
        if (container.has(FrameworkJobRegistry) === false || container.has(FrameworkJobQueue) === false)
        {
            return;
        }

        const manager = await container.resolve(MailManager as unknown as ServiceConstructor<MailManager>);
        const dispatcher = MailManager.dispatcherOf(manager);
        const frameworkJobs = await container.resolve(FrameworkJobRegistry);

        // The container only uses these classes as lookup tokens and
        // never calls `new` on them; the casts bridge the strict variance
        // on the constructor signatures.
        container.registerFrameworkTransientFactory(
            QueuedMailExceptionHandler,
            () => new QueuedMailExceptionHandler(),
            "QueuedMailExceptionHandler"
        );

        container.registerFrameworkTransientFactory(
            DeliverQueuedMailJob as unknown as ServiceConstructor<DeliverQueuedMailJob>,
            () => new DeliverQueuedMailJob(dispatcher),
            "DeliverQueuedMailJob"
        );

        container.registerFrameworkTransientFactory(
            DeliverQueuedMailOnceJob as unknown as ServiceConstructor<DeliverQueuedMailOnceJob>,
            () => new DeliverQueuedMailOnceJob(dispatcher),
            "DeliverQueuedMailOnceJob"
        );

        frameworkJobs.register(container, DeliverQueuedMailJob, "DeliverQueuedMailJob");
        frameworkJobs.register(container, DeliverQueuedMailOnceJob, "DeliverQueuedMailOnceJob");
    }

    /**
     * The framework's own prune of the mail history, registered here for
     * the reason the delivery jobs are. The job is registered whether or
     * not the history is on, so a run queued before it was turned off
     * still finds its class.
     *
     * It is scheduled hourly, as one entry, only while the history is on
     * and only on a queue connection with the database driver, where a
     * worker can run it: a `sync` connection runs each job inside the
     * code that queues it, and has no worker to run a schedule. There,
     * `mail:prune` does the same work by hand. An hour is the same in
     * every zone, so the entry names UTC rather than depend on the
     * application's own.
     */
    private static async registerPruneJob(container: ServiceContainer, settings: MailSettings): Promise<void>
    {
        if (container.has(FrameworkJobRegistry) === false || container.has(FrameworkJobQueue) === false)
        {
            return;
        }

        const manager = await container.resolve(MailManager as unknown as ServiceConstructor<MailManager>);

        // The container only uses this class as a lookup token and never
        // calls `new` on it; the cast bridges the strict variance on the
        // constructor signature.
        container.registerFrameworkTransientFactory(
            PruneMailHistoryJob as unknown as ServiceConstructor<PruneMailHistoryJob>,
            () => new PruneMailHistoryJob(manager),
            "PruneMailHistoryJob"
        );

        (await container.resolve(FrameworkJobRegistry)).register(container, PruneMailHistoryJob, "PruneMailHistoryJob");

        if (settings.isHistoryEnabled === false)
        {
            return;
        }

        const queueConfig = config.getOrFail<QueueConfigShape>("queue");
        const queueConnectionName = settings.historyPruneQueueConnectionName ?? queueConfig.default;
        const queueConnection = queueConfig.connections[queueConnectionName];

        if (queueConnection === undefined)
        {
            throw new MailConfigInvalidError(
                "mail.history.prune.queueConnection",
                `names '${queueConnectionName}', which config/queue.ts does not declare. It declares: ` +
                `${Object.keys(queueConfig.connections).join(", ")}.`
            );
        }

        if (queueConnection.driver !== "database")
        {
            return;
        }

        (await container.resolve(FrameworkJobQueue))
            .schedule("The Mail framework module")
            .job(PruneMailHistoryJob, null, { connection: queueConnectionName })
            .hourly()
            .timezone("UTC");
    }

    /**
     * The queue connection `mail.queue.connection` names for every
     * queued mail, which must be one `config/queue.ts` declares: every
     * `queue()` that does not name its own would otherwise be refused
     * until the config was changed and the app restarted. A kernel
     * without the Queue module refuses `queue()` anyway, so nothing is
     * checked there.
     */
    private static requireQueueConnection(container: ServiceContainer, settings: MailSettings): void
    {
        if (settings.queueConnectionName === null || container.has(FrameworkJobQueue) === false)
        {
            return;
        }

        const queueConnections = config.getOrFail<QueueConfigShape>("queue").connections;

        if (Object.hasOwn(queueConnections, settings.queueConnectionName) === false)
        {
            throw new MailConfigInvalidError(
                "mail.queue.connection",
                `names '${settings.queueConnectionName}', which config/queue.ts does not declare. It declares: ` +
                `${Object.keys(queueConnections).join(", ")}.`
            );
        }
    }

    /**
     * The mail history is kept in a database, so an app that turns it on
     * needs a connection to keep it on. No connection named, or one that
     * config/database.ts does not declare, fails the boot, since no row
     * could be written until the config was changed and the app
     * restarted. The table is not checked: `mail:install-table` can
     * create it while the app runs, and until it does, each row that
     * cannot be written is logged, naming that command, and the mail it
     * describes is not affected.
     */
    private static async requireHistoryConnection(container: ServiceContainer, settings: MailSettings): Promise<void>
    {
        const configuredNames = container.has(DatabaseManager)
            ? (await container.resolve(DatabaseManager)).configuredConnectionNames()
            : [];
        const connectionName = settings.historyConnectionName ?? config<string | null>("database.default", null);

        if (connectionName === null)
        {
            throw new MailConfigInvalidError(
                "mail.history.enabled",
                "the mail history is on, but config/database.ts names no default connection for it to be kept on. " +
                "Name a connection in mail.history.connection, or set mail.history.enabled to false."
            );
        }

        if (configuredNames.includes(connectionName) === false)
        {
            throw new MailConfigInvalidError(
                settings.historyConnectionName === null ? "database.default" : "mail.history.connection",
                `names '${connectionName}', which config/database.ts does not declare. It declares: ` +
                `${configuredNames.length === 0 ? "(none)" : configuredNames.join(", ")}.`
            );
        }
    }

    /**
     * Two settings that suit development and are a mistake in production:
     * a default mailer that only writes to the log, so no mail leaves the
     * server, and a mail server reached with no encryption, so mail and
     * the login cross the network in plain text.
     */
    private static warnOfUnsafeProductionSettings(settings: MailSettings): void
    {
        if (settings.mailers.get(settings.defaultMailerName)?.driver === MailDriverName.Log)
        {
            log().channel("Mail").warn(
                `The default mailer, '${settings.defaultMailerName}', uses the 'log' driver, so no mail leaves this ` +
                "server: each one is written to the log, with its links. Set MAIL_MAILER to a mailer that sends."
            );
        }

        for (const [mailerName, mailerSettings] of settings.mailers)
        {
            if (mailerSettings.driver === MailDriverName.Smtp && mailerSettings.encryption === MailEncryption.None)
            {
                log().channel("Mail").warn(
                    `The mailer '${mailerName}' reaches its mail server with no encryption (encryption: 'none'), so ` +
                    "mail and the login cross the network in plain text. Use 'starttls' or 'tls'."
                );
            }
        }
    }
}
