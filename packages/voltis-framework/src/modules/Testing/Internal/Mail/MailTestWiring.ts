import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";
import type { JobClass } from "@voltis/modules/Job/Types/JobClass";
import type { MailConfigShape } from "@voltis/modules/Mail/Config/MailConfig";
import { MailHistory } from "@voltis/modules/Mail/History/MailHistory";
import { MailConfigValidator } from "@voltis/modules/Mail/Internal/MailConfigValidator";
import { MailDispatcher } from "@voltis/modules/Mail/Internal/MailDispatcher";
import { MailOutcomeReporter } from "@voltis/modules/Mail/Internal/MailOutcomeReporter";
import { MailManager } from "@voltis/modules/Mail/MailManager";
import { MailSettings } from "@voltis/modules/Mail/MailSettings";
import { FrameworkJobQueue } from "@voltis/modules/Queue/FrameworkJobs/FrameworkJobQueue";
import type { QueueOptions } from "@voltis/modules/Queue/Types/QueueOptions";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import type { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import type { EventRecorderOptions } from "@voltis/modules/Testing/Internal/Events/EventRecorder";
import { InMemoryMailDriver } from "@voltis/modules/Testing/Internal/Mail/InMemoryMailDriver";
import { MailEventRecording } from "@voltis/modules/Testing/Internal/Mail/MailEventRecording";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";

/** What a case may change about the wiring; everything else is the default below. */
export type MailTestWiringOptions = {
    /**
     * `mail.*` settings over the defaults, each top-level key replacing
     * the default's. The config is validated as the boot validates it.
     */
    readonly mail?: Partial<MailConfigShape>;

    /**
     * Whether the config names a sender, `mail.from`. It does unless a
     * case turns this off, for the cases about a mail whose sender comes
     * from the call or the mail class alone.
     */
    readonly configuresSender?: boolean;

    /** `app.url`, which a message id's domain and every full link are made from. */
    readonly applicationUrl?: string | null;

    /**
     * The container mail classes are built from: a scanned fixture tree's,
     * for the cases that send a mail class, since a class must be found by
     * its key. The database's container when a database is given and this
     * is not, otherwise an empty one.
     */
    readonly container?: ServiceContainer;

    /**
     * A fake database whose manager the container holds, as a booted app's
     * holds its `DatabaseManager`, so `send()` and `queue()` can see the
     * transactions around them. With none, the app has no Database module.
     */
    readonly database?: FakeDatabase;

    /**
     * Whether the container holds a `FrameworkJobQueue`, as it does in an
     * app with the Queue module. Its pushes are recorded, not run. With
     * none, `queue()` is refused.
     */
    readonly withQueue?: boolean;

    /**
     * Whether every mailer's driver is replaced by an in-memory one. On by
     * default; off for the cases about the drivers the config builds.
     */
    readonly replacesDrivers?: boolean;

    /** Listeners registered beside the recorder, after it. */
    readonly registerListeners?: (events: EventRegistrar) => void;

    /** Read at each event's delivery and kept beside it. */
    readonly recorderOptions?: EventRecorderOptions;
};

/** One job the Mail module handed the framework job queue. */
export type RecordedFrameworkPush = {
    /**
     * Which of the queue's two routes the push took: `push()`, onto the
     * framework's own `voltis` queue, or `pushToApplicationQueue()`, onto
     * a queue of the application's.
     */
    readonly route: "framework-queue" | "application-queue";

    /** The job's class name, read from its `displayName`. */
    readonly jobName: string;

    readonly payload: unknown;

    /** The options the push was given, or `null` when it was given none. */
    readonly options: QueueOptions | null;
};

/**
 * A Mail module wired as a booted app wires it: the config validated and
 * read into settings, the history, the outcome reporter and the
 * dispatcher, and the manager over them, registered on the container
 * under the type name `MailManager`, so a class the container builds can
 * be given it. A real view renderer is on the container, so mail views
 * render; every mailer sends through an in-memory driver unless a case
 * asks for the configured ones; and the mail events reach a recorder.
 *
 * The default config has two mailers, `primary` (the default) and
 * `secondary`, both `log` mailers, and a sender, `hello@example.test`.
 */
export class MailTestWiring
{
    public static readonly displayName: string = "MailTestWiring";

    /** `app.url` when a case names none. */
    public static readonly DEFAULT_APPLICATION_URL: string = "https://app.example.test";

    /** The default config's two mailers, with no sender. */
    private static readonly DEFAULT_MAILERS_CONFIG: MailConfigShape = {
        default: "primary",
        mailers: {
            primary: { driver: "log" },
            secondary: { driver: "log" },
        },
    };

    /** The config the wiring starts from. */
    public static readonly DEFAULT_MAIL_CONFIG: MailConfigShape = {
        ...MailTestWiring.DEFAULT_MAILERS_CONFIG,
        from: { address: "hello@example.test", name: "Example" },
    };

    public readonly settings: MailSettings;

    public readonly manager: MailManager;

    public readonly container: ServiceContainer;

    public readonly events: MailEventRecording;

    private readonly inMemoryDrivers: Map<string, InMemoryMailDriver> = new Map<string, InMemoryMailDriver>();

    private readonly recordedPushes: RecordedFrameworkPush[] = [];

    private constructor(options: MailTestWiringOptions)
    {
        const mailConfig = MailTestWiring.mailConfigFor(options);

        MailConfigValidator.validate(mailConfig);

        this.settings = MailSettings.fromConfig(
            mailConfig,
            options.applicationUrl === undefined ? MailTestWiring.DEFAULT_APPLICATION_URL : options.applicationUrl
        );
        this.container = options.container ?? options.database?.container ?? createTestServiceContainer();
        this.events = MailEventRecording.create(options.registerListeners, options.recorderOptions);

        this.registerViewRenderer();
        this.registerDatabaseManager(options.database ?? null);

        if (options.withQueue === true)
        {
            this.registerRecordingJobQueue();
        }

        const history = new MailHistory(this.container, this.settings);

        this.manager = new MailManager(
            this.settings,
            new MailDispatcher(this.container, this.settings, new MailOutcomeReporter(this.events.frameworkEvents, history)),
            history
        );

        // The container only uses the class as a lookup token, as the
        // Mail module's own registration does.
        this.container.registerFrameworkSingleton(
            MailManager as unknown as ServiceConstructor<MailManager>,
            this.manager,
            "MailManager"
        );
    }

    public static async create(options: MailTestWiringOptions = {}): Promise<MailTestWiring>
    {
        const wiring = new MailTestWiring(options);

        if (options.replacesDrivers !== false)
        {
            await wiring.replaceEveryDriver();
        }

        return wiring;
    }

    /**
     * The in-memory driver the mailer `mailerName` sends through, or the
     * default mailer's when no name is given. Fails loud when the wiring
     * was built with the configured drivers.
     */
    public driver(mailerName: string = this.settings.defaultMailerName): InMemoryMailDriver
    {
        const driver = this.inMemoryDrivers.get(mailerName);

        if (driver === undefined)
        {
            throw new Error(
                `The mailer '${mailerName}' has no in-memory driver: it is not declared, or the wiring was built ` +
                "with replacesDrivers: false."
            );
        }

        return driver;
    }

    /** Every job the Mail module handed the framework job queue, in order. */
    public get pushes(): readonly RecordedFrameworkPush[]
    {
        return [...this.recordedPushes];
    }

    /**
     * The default config with the case's keys over it. A case that
     * configures no sender starts from the defaults without one, so the
     * config has no `from` key at all, and may not name one itself.
     */
    private static mailConfigFor(options: MailTestWiringOptions): MailConfigShape
    {
        if (options.configuresSender !== false)
        {
            return { ...MailTestWiring.DEFAULT_MAIL_CONFIG, ...options.mail };
        }

        if (options.mail?.from !== undefined)
        {
            throw new Error("MailTestWiring was told configuresSender: false and given a mail.from: the two contradict each other.");
        }

        return { ...MailTestWiring.DEFAULT_MAILERS_CONFIG, ...options.mail };
    }

    private async replaceEveryDriver(): Promise<void>
    {
        for (const mailerName of this.settings.mailers.keys())
        {
            const driver = new InMemoryMailDriver(mailerName);

            this.inMemoryDrivers.set(mailerName, driver);
            await this.manager.replaceDriver(mailerName, driver);
        }
    }

    private registerViewRenderer(): void
    {
        if (this.container.has(ViewRenderer))
        {
            return;
        }

        const sanitiser = new HtmlSanitiser();

        this.container.registerFrameworkSingleton(HtmlSanitiser, sanitiser, "HtmlSanitiser");
        this.container.registerFrameworkSingleton(ViewRenderer, new ViewRenderer(sanitiser), "ViewRenderer");
    }

    /**
     * A fake database's own container already holds its manager, so it is
     * registered only on another container, such as a scanned fixture
     * tree's.
     */
    private registerDatabaseManager(database: FakeDatabase | null): void
    {
        if (database === null || this.container === database.container)
        {
            return;
        }

        // The container only uses the class as a lookup token, as the
        // Database module's own registration does.
        this.container.registerFrameworkSingleton(
            DatabaseManager as unknown as ServiceConstructor<DatabaseManager>,
            database.manager,
            "DatabaseManager"
        );
    }

    private registerRecordingJobQueue(): void
    {
        const frameworkJobQueue = new FrameworkJobQueue({
            push: async (job, payload, options) =>
            {
                this.recordPush("framework-queue", job, payload, options);
            },
            pushToApplicationQueue: async (job, payload, options) =>
            {
                this.recordPush("application-queue", job, payload, options);
            },
            schedule: () =>
            {
                throw new Error("MailTestWiring's framework job queue records pushes only, and schedules nothing.");
            },
        });

        this.container.registerFrameworkSingleton(FrameworkJobQueue, frameworkJobQueue, "FrameworkJobQueue");
    }

    private recordPush(
        route: RecordedFrameworkPush["route"],
        job: JobClass,
        payload: unknown,
        options: QueueOptions | undefined
    ): void
    {
        this.recordedPushes.push({ route: route, jobName: readConstructorName(job), payload: payload, options: options ?? null });
    }
}
