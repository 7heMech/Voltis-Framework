import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeEndedError } from "#voltis/modules/Container/RequestScope/Errors/RequestScopeEndedError";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ClassMetadata } from "#voltis/modules/Container/Types/ClassMetadata";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";
import type { TransactionPlacementOutcome } from "#voltis/modules/Database/Types/TransactionPlacementOutcome";
import { Clock } from "#voltis/modules/DateTime/Clock";
import type { DispatchableEvent } from "#voltis/modules/Events/DispatchableEvent";
import type { ListenerConstructor } from "#voltis/modules/Events/Types/ListenerConstructor";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";
import { InvalidJobClassError } from "#voltis/modules/Job/Errors/InvalidJobClassError";
import type { FrameworkJobRegistry } from "#voltis/modules/Job/FrameworkJobRegistry";
import { JobClassGuard } from "#voltis/modules/Job/JobClassGuard";
import type { JobKernel } from "#voltis/modules/Job/JobKernel";
import { JobProtocol } from "#voltis/modules/Job/JobProtocol";
import { JobPayloadCodec } from "#voltis/modules/Job/Payload/JobPayloadCodec";
import { QueuedListenerPayload } from "#voltis/modules/Job/Payload/QueuedListenerPayload";
import type { JobClass } from "#voltis/modules/Job/Types/JobClass";
import type { JobPayloadValue } from "#voltis/modules/Job/Types/JobPayloadValue";
import type { QueuedClassRole } from "#voltis/modules/Job/Types/QueuedClassRole";
import type { QueuedWorkKind } from "#voltis/modules/Job/Types/QueuedWorkKind";
import { SyncJobRunner } from "#voltis/modules/Queue/Drivers/Sync/SyncJobRunner";
import { SyncQueueDriver } from "#voltis/modules/Queue/Drivers/Sync/SyncQueueDriver";
import type { DatabaseQueueConnectionConfig, QueueConnectionConfig } from "#voltis/modules/Queue/Config/QueueConfig";
import { DatabaseQueueDriver } from "#voltis/modules/Queue/Drivers/Database/DatabaseQueueDriver";
import { QueueTableInstaller } from "#voltis/modules/Queue/Drivers/Database/QueueTableInstaller";
import { QueueTables } from "#voltis/modules/Queue/Drivers/Database/QueueTables";
import type { QueueDriver, WorkableQueueDriver } from "#voltis/modules/Queue/Drivers/QueueDriver";
import { QueueClosedError } from "#voltis/modules/Queue/Errors/QueueClosedError";
import { QueueConfigInvalidError } from "#voltis/modules/Queue/Errors/QueueConfigInvalidError";
import { QueueDriverNotWorkableError } from "#voltis/modules/Queue/Errors/QueueDriverNotWorkableError";
import { QueueWiringError } from "#voltis/modules/Queue/Errors/QueueWiringError";
import { FrameworkJobQueue } from "#voltis/modules/Queue/FrameworkJobs/FrameworkJobQueue";
import { ScheduleDefinitionError } from "#voltis/modules/Queue/Errors/ScheduleDefinitionError";
import { UnknownQueueConnectionError } from "#voltis/modules/Queue/Errors/UnknownQueueConnectionError";
import { JobEnvelopeFactory } from "#voltis/modules/Queue/Internal/JobEnvelopeFactory";
import { JobOptionResolver } from "#voltis/modules/Queue/Internal/JobOptionResolver";
import { JobPlacement } from "#voltis/modules/Queue/Internal/JobPlacement";
import { DatabaseJobHistory } from "#voltis/modules/Queue/History/DatabaseJobHistory";
import { log } from "#voltis/modules/Logging/Helpers/log";
import type { QueueSettings } from "#voltis/modules/Queue/QueueSettings";
import { Schedule } from "#voltis/modules/Queue/Scheduling/Schedule";
import { ScheduleRegistrationWindow } from "#voltis/modules/Queue/Scheduling/ScheduleRegistrationWindow";
import { ScheduleRegistry } from "#voltis/modules/Queue/Scheduling/ScheduleRegistry";
import { ScheduleRunner } from "#voltis/modules/Queue/Scheduling/ScheduleRunner";
import type { ScheduleEntry } from "#voltis/modules/Queue/Scheduling/Types/ScheduleEntry";
import type { DeclaredQueueOptions } from "#voltis/modules/Queue/Types/DeclaredQueueOptions";
import type { FrameworkJobQueueChoice } from "#voltis/modules/Queue/Types/FrameworkJobQueueChoice";
import type { QueueableWork } from "#voltis/modules/Queue/Types/QueueableWork";
import type { QueueArguments } from "#voltis/modules/Queue/Types/QueueArguments";
import type { QueueOptions } from "#voltis/modules/Queue/Types/QueueOptions";
import { LeaseKeeper } from "#voltis/modules/Queue/Worker/LeaseKeeper";
import { QueueWorker } from "#voltis/modules/Queue/Worker/QueueWorker";
import type { QueueWorkerOptions } from "#voltis/modules/Queue/Worker/Types/QueueWorkerOptions";

/**
 * The process-wide owner of the queue connections: `this.queue()`, the `Queue`
 * facade, the `queue()` helper and constructor injection all reach it. A job
 * describes what work should happen; this decides when and how it runs.
 *
 * A class injecting it names the field `queues`, because the bases' own
 * `queue()` method already takes the name `queue`.
 *
 * It also queues the deliveries to queued listeners, for the event
 * dispatcher, which the Queue module connects to it at boot, and holds the
 * schedule: the entries every module declares in its `schedule()` hook,
 * and the framework's own.
 *
 * Drivers are built lazily from config, one per connection, so a configured
 * but unused connection costs nothing.
 *
 * TODO: custom driver registration, for an app or a package with a store of
 * its own.
 */
export class QueueManager
{
    public static readonly displayName: string = "QueueManager";

    private readonly drivers = new Map<string, QueueDriver>();
    private readonly optionResolver: JobOptionResolver;
    private readonly placement: JobPlacement;
    private readonly scheduleRegistry: ScheduleRegistry;

    private jobKernel: JobKernel | null = null;
    private frameworkJobsConnected: boolean = false;
    private scheduleRegistrationOpened: boolean = false;
    private isClosed: boolean = false;

    public constructor(
        private readonly settings: QueueSettings,
        private readonly container: ServiceContainer,
        private readonly frameworkJobs: FrameworkJobRegistry
    )
    {
        this.optionResolver = new JobOptionResolver(settings);
        this.scheduleRegistry = new ScheduleRegistry(settings.appTimeZone);
        this.placement = new JobPlacement(
            async (connectionName) => await this.transactionPlacementFor(connectionName)
        );
    }

    /**
     * Queues `job` with `payload`, the plain data it reads as `this.payload`,
     * and `options` over what its class and `config/queue.ts` declare.
     *
     * Everything is checked here, before anything is stored or run, so a
     * mistake surfaces in the code that made it, the same under every driver:
     * a push from work that outlived its request, a class no worker could find
     * again or run, an option outside its domain, a payload a queue could not
     * carry.
     *
     * A job exists only if every transaction around the call stands. It goes
     * into a transaction it can join, or otherwise waits for the COMMIT, so a
     * rollback drops it. Refused while a `beginTransaction()` handle is open in
     * the request, and from work a transaction left running once that
     * transaction has settled.
     *
     * On a sync connection with no transaction around the call, the job runs
     * before this resolves, and its failure throws here. Inside a transaction
     * it runs at the COMMIT, after this has resolved, so a failure is reported
     * and goes no further.
     */
    public async push<PayloadType>(
        job: JobClass<PayloadType>,
        ...queueArguments: QueueArguments<PayloadType>
    ): Promise<void>
    {
        const [payload, options] = queueArguments as unknown as readonly [unknown?, QueueOptions?];
        const jobMetadata = this.requireQueueableJobClass(job);

        // TODO(VOLT-760): remove once placementOf() matches classes by identity in
        // development as it does in a build.
        await this.requireKeyLoadsClass(job, jobMetadata, "job");

        this.requireOpenAndLiveScope(jobMetadata.className, "job");

        await this.queueNow(this.jobWorkOf("job", job, jobMetadata.classKey, jobMetadata.className, payload, options));
    }

    /**
     * Hands out the one way to queue and schedule the framework's own jobs:
     * the Queue module's, called once per boot from its `register()`,
     * before any application code runs. Refused a second time, so code that
     * runs later, an application's included, cannot obtain it.
     */
    public connectFrameworkJobs(): FrameworkJobQueue
    {
        if (this.frameworkJobsConnected)
        {
            throw new QueueWiringError("framework-jobs-already-connected");
        }

        this.frameworkJobsConnected = true;

        return new FrameworkJobQueue({
            push: async (job, payload, options) =>
                await this.queueFrameworkJob(job, payload, options, "framework-queue"),
            pushToApplicationQueue: async (job, payload, options) =>
                await this.queueFrameworkJob(job, payload, options, "application-queue"),
            schedule: (declaredBy) => this.frameworkScheduleFor(declaredBy),
        });
    }

    /**
     * Refuses a queued listener the queue could not run, as it is
     * registered at boot: a class a worker could not find again by its key,
     * an option outside its domain, or a connection `config/queue.ts` does
     * not declare. The event dispatcher calls it, through the queue the
     * Queue module connects to it.
     */
    public requireQueueableListener(listenerClass: ListenerConstructor): void
    {
        const listenerMetadata = this.requirePlaced(listenerClass, "listener");
        const resolvedOptions = this.optionResolver.resolve(
            QueueManager.declaredOptionsOfListener(listenerClass),
            listenerMetadata.className,
            "listener",
            undefined
        );

        this.connectionEntryFor(resolvedOptions.connection);
    }

    /**
     * Refuses an event a queued listener could not receive: one of a class a
     * worker could not find again by its key, or one holding a value the queue
     * cannot carry, named by its field. Synchronous and free of I/O, so a
     * dispatch refuses before any of the event's listeners runs, and a commit
     * declaring the event before it sends any SQL.
     */
    public requireQueueableEvent(event: DispatchableEvent): void
    {
        this.encodeEvent(event);
    }

    /**
     * Queues one delivery of `event` to `listenerClass`, a queued listener,
     * with the options its class and `config/queue.ts` declare. A delivery
     * stands or falls with the transactions around the dispatch, as a job
     * does. On a sync connection with no transaction around the dispatch it
     * runs before this resolves, and inside one at the COMMIT.
     */
    public async pushListener(listenerClass: ListenerConstructor, event: DispatchableEvent): Promise<void>
    {
        const listenerMetadata = this.requirePlaced(listenerClass, "listener");
        const eventClass = event.constructor as ServiceConstructor;
        const eventMetadata = this.requirePlaced(eventClass, "event");

        // TODO(VOLT-760): remove once placementOf() matches classes by identity in
        // development as it does in a build.
        await this.requireKeyLoadsClass(listenerClass, listenerMetadata, "listener");
        await this.requireKeyLoadsClass(eventClass, eventMetadata, "event");

        this.requireOpenAndLiveScope(listenerMetadata.className, "listener");

        const resolvedOptions = this.optionResolver.resolve(
            QueueManager.declaredOptionsOfListener(listenerClass),
            listenerMetadata.className,
            "listener",
            undefined
        );

        await this.queueNow({
            kind: "listener",
            classKey: listenerMetadata.classKey,
            className: listenerMetadata.className,
            encodedPayload: this.encodeEvent(event),
            options: resolvedOptions,
        });
    }

    /**
     * Queues one of the framework's own jobs, found by the key it is
     * registered under, on the framework's own queue or on one of the
     * application's. Reached only through the `FrameworkJobQueue` this
     * hands out.
     */
    private async queueFrameworkJob(
        job: JobClass,
        payload: unknown,
        options: QueueOptions | undefined,
        frameworkJobQueue: FrameworkJobQueueChoice
    ): Promise<void>
    {
        const work = this.frameworkJobWorkOf(job, payload, options, frameworkJobQueue);

        this.requireOpenAndLiveScope(work.className, "framework");

        await this.queueNow(work);
    }

    /**
     * The schedule the framework declares its own entries on. Reached only
     * through the `FrameworkJobQueue` this hands out.
     */
    private frameworkScheduleFor(declaredBy: string): Schedule
    {
        return new Schedule((job, payload, options) =>
        {
            const work = this.checkingScheduledWork(declaredBy, job, () =>
                this.frameworkJobWorkOf(job as JobClass, payload, options, "framework-queue")
            );

            // Built by its factory, so graph validation has nothing to walk.
            return this.scheduleRegistry.addDraft(work, null, declaredBy);
        });
    }

    /**
     * Opens schedule registration: the kernel's, called once per boot to run
     * every module's `schedule()` hook, then close it. Closing fixes the
     * schedule, the framework's own entries included. Refused a second time.
     */
    public openScheduleRegistration(): ScheduleRegistrationWindow
    {
        if (this.scheduleRegistrationOpened)
        {
            throw new QueueWiringError("schedule-registration-already-opened");
        }

        this.scheduleRegistrationOpened = true;

        return new ScheduleRegistrationWindow({
            scheduleFor: (moduleLabel) => this.moduleSchedule(moduleLabel),
            validatedJobClasses: () => this.scheduleRegistry.validatedJobClasses(),
            close: () => this.closeScheduleRegistration(),
        });
    }

    /**
     * The schedule entries that queue on `connectionName`, which its workers
     * run. For the queue's own commands.
     */
    public scheduleEntriesFor(connectionName: string): readonly ScheduleEntry[]
    {
        const entries = this.scheduleRegistry.entries();

        if (entries === null)
        {
            throw new QueueWiringError("schedule-registration-not-closed");
        }

        return entries.filter((entry) => entry.work.options.connection === connectionName);
    }

    /**
     * The schedule entries on a queue connection no worker can serve, such
     * as a sync connection, which therefore never run. For the queue's own
     * commands.
     */
    public scheduleEntriesNoWorkerCanRun(): readonly ScheduleEntry[]
    {
        const entries = this.scheduleRegistry.entries();

        if (entries === null)
        {
            throw new QueueWiringError("schedule-registration-not-closed");
        }

        const workableConnectionNames = new Set(this.workableConnectionNames());

        return entries.filter((entry) => workableConnectionNames.has(entry.work.options.connection) === false);
    }

    /**
     * Hands the queue the job runtime, which a sync connection runs its jobs
     * through. The Queue module calls it once per boot.
     */
    public connectJobKernel(jobKernel: JobKernel): void
    {
        if (this.jobKernel !== null)
        {
            throw new QueueWiringError("job-kernel-already-connected");
        }

        this.jobKernel = jobKernel;
    }

    /**
     * The connection a job goes on when nothing names one, and its driver,
     * for a status display.
     */
    public defaultConnection(): { readonly connectionName: string; readonly driverName: string }
    {
        const connectionName = this.settings.defaultConnection;

        return { connectionName: connectionName, driverName: this.connectionEntryFor(connectionName).driver };
    }

    /**
     * A connection's driver as a worker needs it. For the queue's own commands.
     */
    public async workableDriverFor(connectionName: string): Promise<WorkableQueueDriver>
    {
        this.requireDatabaseEntry(connectionName);

        const driver = await this.driverFor(connectionName);

        if (QueueManager.isWorkable(driver) === false)
        {
            throw new QueueDriverNotWorkableError(connectionName, this.workableConnectionNames());
        }

        return driver;
    }

    /**
     * A worker for a connection's jobs, for `queue:work`. It runs them through
     * this manager's job runtime, the one a sync connection uses, so a job
     * runs the same either way.
     */
    public async createWorker(options: QueueWorkerOptions): Promise<QueueWorker>
    {
        const driver = await this.workableDriverFor(options.connectionName);
        const workerId = QueueWorker.newWorkerId();

        return new QueueWorker(options, {
            workerId: workerId,
            driver: driver,
            jobKernel: this.requireJobKernel(),
            history: await this.jobHistoryFor(options.connectionName),
            scheduleRunner: new ScheduleRunner({
                workerId: workerId,
                entries: this.scheduleEntriesFor(options.connectionName),
                driver: driver,
                startTimer: ScheduleRunner.startSteppedTimer,
            }),
            settings: this.settings,
            container: this.container,
            startLeaseThread: LeaseKeeper.startThreadFromEntry,
        });
    }

    /** What creates a connection's tables. For the queue's own commands. */
    public async tableInstallerFor(connectionName: string): Promise<QueueTableInstaller>
    {
        const entry = this.requireDatabaseEntry(connectionName);

        return new QueueTableInstaller(
            connectionName,
            await this.databaseConnectionFor(connectionName, entry),
            QueueTables.resolveNames(entry.tables)
        );
    }

    /** What became of a connection's jobs. For the queue's own commands. */
    public async jobHistoryFor(connectionName: string): Promise<DatabaseJobHistory>
    {
        const entry = this.requireDatabaseEntry(connectionName);

        return new DatabaseJobHistory(
            await this.databaseConnectionFor(connectionName, entry),
            QueueTables.resolveNames(entry.tables)
        );
    }

    /**
     * Whether finished jobs are kept, and for how long before the
     * framework's prune job removes them. For the queue's own commands.
     */
    public finishedJobRetention(): { readonly keepsFinishedJobs: boolean; readonly retentionMs: number }
    {
        return {
            keepsFinishedJobs: this.settings.keepsFinishedJobs,
            retentionMs: this.settings.finishedJobRetentionMs,
        };
    }

    /**
     * How long an idle worker waits before it looks for a job again,
     * `worker.pollInterval`, in milliseconds. For the queue's own commands.
     */
    public workerPollIntervalMs(): number
    {
        return this.settings.pollIntervalMs;
    }

    /** Refuses every later push. Jobs already stored stay for a worker. */
    public close(): void
    {
        this.isClosed = true;
    }

    /**
     * The checks that make a class queueable, in the order that names the most
     * useful problem. The class must carry the job brand and be transient, and
     * the container must be able to find it again by its key alone, in
     * development and in a build. Wiring errors below a job still surface at
     * its first run.
     */
    private requireQueueableJobClass(job: unknown): ClassMetadata
    {
        const jobClass = JobClassGuard.requireRunnable(this.container, job, readConstructorName(job));

        return this.requirePlaced(jobClass, "job");
    }

    /**
     * The container must be able to find a class again by its key alone, in
     * development and in a build, since a worker loads it from a row.
     */
    private requirePlaced(constructor: ServiceConstructor, role: QueuedClassRole): ClassMetadata
    {
        const placement = this.container.placementOf(constructor);

        switch (placement.outcome)
        {
            case "placed":
                return placement.metadata;
            case "ambiguous":
                throw new InvalidJobClassError(readConstructorName(constructor), "ambiguous", role);
            case "unexported":
                throw new InvalidJobClassError(placement.metadata.className, "unexported", role);
            case "unscanned":
                throw new InvalidJobClassError(readConstructorName(constructor), "unscanned", role);
        }
    }

    /**
     * Refuses a class whose key loads another class. In development
     * `placementOf()` finds a class by its name, so a class the container
     * never scanned, declared in `bootstrap/` or a test file say, that
     * shares its name with exactly one scanned class is placed under that
     * other class's key, and a worker would run the other class. Loading
     * the key and comparing the class it gives with the one queued refuses
     * that as unscanned, as a build does. In a build the key came from the
     * class itself, so the two are always the same class there.
     */
    private async requireKeyLoadsClass(
        constructor: ServiceConstructor,
        metadata: ClassMetadata,
        role: QueuedClassRole
    ): Promise<void>
    {
        const loadedConstructor = await this.container.loadConstructorByClassKey(metadata.classKey);

        if (loadedConstructor !== constructor)
        {
            throw new InvalidJobClassError(readConstructorName(constructor), "unscanned", role);
        }
    }

    /**
     * An event as a queued listener's delivery carries it, checked by the
     * rules a job's payload follows.
     */
    private encodeEvent(event: DispatchableEvent): JobPayloadValue
    {
        const eventMetadata = this.requirePlaced(event.constructor as ServiceConstructor, "event");

        return QueuedListenerPayload.encode(event, eventMetadata.classKey, eventMetadata.className);
    }

    /**
     * Nothing is queued once the queue has closed, nor by work that outlived
     * its request: nothing awaits it, and its request has gone.
     */
    private requireOpenAndLiveScope(className: string, kind: QueuedWorkKind): void
    {
        if (this.isClosed)
        {
            throw new QueueClosedError(className, kind);
        }

        const frame = RequestScope.currentFrame();

        if (frame !== null && frame.requestScopedInstanceStore.isDisposed)
        {
            throw new RequestScopeEndedError({
                serviceLabel: kind === "listener"
                    ? `The push of a delivery to the queued listener '${className}'`
                    : `The push of job '${className}'`,
                access: "call",
            });
        }
    }

    /**
     * The queue options a listener class declares: those the `Listener`
     * base offers, read by name, since the Queue module does not import it.
     * The domain of each is checked as it is resolved.
     */
    private static declaredOptionsOfListener(listenerClass: ListenerConstructor): DeclaredQueueOptions
    {
        const statics = listenerClass as unknown as DeclaredQueueOptions;

        return {
            queue: statics.queue,
            connection: statics.connection,
            maxAttempts: statics.maxAttempts,
            timeout: statics.timeout,
            backoff: statics.backoff,
            delay: statics.delay,
        };
    }

    /** Checked work for `job`, a scanned job class or one of the framework's own. */
    private jobWorkOf(
        kind: "job" | "framework",
        job: JobClass,
        classKey: string,
        className: string,
        payload: unknown,
        options: QueueOptions | undefined,
        frameworkJobQueue: FrameworkJobQueueChoice = "framework-queue"
    ): QueueableWork
    {
        return {
            kind: kind,
            classKey: classKey,
            className: className,
            options: this.optionResolver.resolve(job, className, kind, options, frameworkJobQueue),
            encodedPayload: JobPayloadCodec.encode(payload === undefined ? null : payload),
        };
    }

    /**
     * Checked work for one of the framework's own jobs. Its key and its
     * name come from the registry it was registered in, since the
     * container's scan knows nothing of it.
     */
    private frameworkJobWorkOf(
        job: JobClass,
        payload: unknown,
        options: QueueOptions | undefined,
        frameworkJobQueue: FrameworkJobQueueChoice
    ): QueueableWork
    {
        const nameForDiagnostics = readConstructorName(job);
        const jobClass = JobClassGuard.requireRunnable(this.container, job, nameForDiagnostics);
        const frameworkJobKey = this.frameworkJobs.keyOf(jobClass);

        if (frameworkJobKey === null)
        {
            throw new InvalidJobClassError(nameForDiagnostics, "not-a-framework-job", "job");
        }

        return this.jobWorkOf(
            "framework",
            jobClass,
            frameworkJobKey,
            JobProtocol.jobNameOf(frameworkJobKey),
            payload,
            options,
            frameworkJobQueue
        );
    }

    /** Queues `work` now, where the transactions around the call decide its fate. */
    private async queueNow(work: QueueableWork): Promise<void>
    {
        const driver = await this.driverFor(work.options.connection);

        await this.placement.place(driver, JobEnvelopeFactory.envelopeFor(work));
    }

    /** The schedule one module's `schedule()` hook declares its entries on. */
    private moduleSchedule(moduleLabel: string): Schedule
    {
        return new Schedule((job, payload, options) =>
        {
            const work = this.checkingScheduledWork(moduleLabel, job, () =>
            {
                // TODO(VOLT-760): in development this places the class by its
                // name, so a job class declared outside modules/ and shared/
                // that shares its name with one scanned job is scheduled under
                // that job's key, and its runs run the scanned job. A push
                // checks the key loads the class it was given
                // (requireKeyLoadsClass()), but this hook is synchronous, so a
                // schedule entry cannot, until placementOf() matches classes by
                // identity in development as it does in a build.
                const jobMetadata = this.requireQueueableJobClass(job);

                return this.jobWorkOf("job", job as JobClass, jobMetadata.classKey, jobMetadata.className, payload, options);
            });

            // The checks passed, so `job` is a scanned job class, and the
            // boot's graph validation walks what it depends on.
            return this.scheduleRegistry.addDraft(work, job as ServiceConstructor, moduleLabel);
        });
    }

    /**
     * Runs the queue's checks on a scheduled job, and refuses what a push
     * would refuse as a schedule's mistake, naming what declared it: a class
     * a worker could not find again, an option outside its domain or naming
     * an unknown connection, a payload the queue could not carry.
     */
    private checkingScheduledWork(declaredBy: string, job: unknown, check: () => QueueableWork): QueueableWork
    {
        try
        {
            const work = check();

            this.connectionEntryFor(work.options.connection);

            return work;
        }
        catch (queueRefusal)
        {
            throw new ScheduleDefinitionError(
                "unqueueable-job",
                declaredBy,
                `the queue refused the entry of ${readConstructorName(job)}: ` +
                (ThrownValueDescriber.messageOf(queueRefusal)),
                { cause: queueRefusal }
            );
        }
    }

    /**
     * Closes the schedule registry, after which no entry can be added.
     * When any entry is on a queue connection whose driver is not
     * `database`, such as a sync connection, it then logs one info line on
     * the `Queue` channel naming those connections. No worker can serve
     * such a connection, so its entries never run, and this line is the only
     * report of that at boot.
     */
    private closeScheduleRegistration(): void
    {
        this.scheduleRegistry.close(Clock.now());

        const unservedEntries = this.scheduleEntriesNoWorkerCanRun();

        if (unservedEntries.length > 0)
        {
            log().channel("Queue").info(
                "Scheduled jobs are declared on a queue connection no worker serves, so they will not run. A " +
                "schedule needs a database queue connection, and a worker running `queue:work` for it.",
                {
                    entries: unservedEntries.length,
                    connections: [...new Set(unservedEntries.map((entry) => entry.work.options.connection))],
                }
            );
        }
    }

    private async driverFor(connectionName: string): Promise<QueueDriver>
    {
        const existingDriver = this.drivers.get(connectionName);

        if (existingDriver !== undefined)
        {
            return existingDriver;
        }

        const builtDriver = await this.buildDriver(connectionName);

        // A push beside this one may have built it during the wait, and one
        // driver serves a connection.
        const driverBuiltMeanwhile = this.drivers.get(connectionName);

        if (driverBuiltMeanwhile !== undefined)
        {
            return driverBuiltMeanwhile;
        }

        this.drivers.set(connectionName, builtDriver);

        return builtDriver;
    }

    /**
     * An own key only: a name can come from a call or a class, and one like
     * `constructor` must not find what every object inherits.
     */
    private connectionEntryFor(connectionName: string): QueueConnectionConfig
    {
        const connections = this.settings.connections;
        const entry = Object.hasOwn(connections, connectionName) ? connections[connectionName] : undefined;

        if (entry === undefined)
        {
            throw new UnknownQueueConnectionError(connectionName, Object.keys(connections));
        }

        return entry;
    }

    private async buildDriver(connectionName: string): Promise<QueueDriver>
    {
        const entry = this.connectionEntryFor(connectionName);

        switch (entry.driver)
        {
            case "sync":
                return this.buildSyncDriver(connectionName);
            case "database":
            {
                const databaseManager = await this.databaseManagerFor(connectionName);

                return new DatabaseQueueDriver(
                    connectionName,
                    entry.connection,
                    databaseManager.connection(entry.connection),
                    QueueTables.resolveNames(entry.tables),
                    this.settings.keepsFinishedJobs,
                    () => databaseManager.standaloneConnectionTargetFor(entry.connection)
                );
            }
        }
    }

    private requireDatabaseEntry(connectionName: string): DatabaseQueueConnectionConfig
    {
        const entry = this.connectionEntryFor(connectionName);

        if (entry.driver !== "database")
        {
            throw new QueueDriverNotWorkableError(connectionName, this.workableConnectionNames());
        }

        return entry;
    }

    private workableConnectionNames(): readonly string[]
    {
        return Object.entries(this.settings.connections)
            .filter(([, entry]) => entry.driver === "database")
            .map(([connectionName]) => connectionName);
    }

    private async databaseConnectionFor(
        connectionName: string,
        entry: DatabaseQueueConnectionConfig
    ): Promise<DatabaseConnection>
    {
        return (await this.databaseManagerFor(connectionName)).connection(entry.connection);
    }

    private async databaseManagerFor(connectionName: string): Promise<DatabaseManager>
    {
        if (this.container.has(DatabaseManager) === false)
        {
            throw new QueueConfigInvalidError(
                `queue.connections.${connectionName}.driver`,
                "uses the database driver, but this application has no Database module."
            );
        }

        return await this.container.resolve(DatabaseManager);
    }

    private static isWorkable(driver: QueueDriver): driver is WorkableQueueDriver
    {
        return "reserve" in driver;
    }

    private buildSyncDriver(connectionName: string): SyncQueueDriver
    {
        const syncJobRunner = new SyncJobRunner(this.requireJobKernel());

        return new SyncQueueDriver(
            connectionName,
            this.settings.isProductionEnvironment,
            async (envelope) => await syncJobRunner.run(connectionName, envelope)
        );
    }

    private requireJobKernel(): JobKernel
    {
        if (this.jobKernel === null)
        {
            throw new QueueWiringError("job-kernel-not-connected");
        }

        return this.jobKernel;
    }

    /**
     * With no Database module, as in a headless kernel, no transaction can
     * exist.
     */
    private async transactionPlacementFor(connectionName: string | null): Promise<TransactionPlacementOutcome>
    {
        if (this.container.has(DatabaseManager) === false)
        {
            return { outcome: "none" };
        }

        const databaseManager = await this.container.resolve(DatabaseManager);

        return await databaseManager.transactionPlacementFor(connectionName);
    }
}
