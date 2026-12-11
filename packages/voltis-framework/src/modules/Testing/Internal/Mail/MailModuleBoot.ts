import type { ConfigRepository } from "#voltis/modules/Config/ConfigRepository";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { EventsFrameworkModule } from "#voltis/modules/Events/EventsFrameworkModule";
import { MailFrameworkModule } from "#voltis/modules/Mail/MailFrameworkModule";
import { MailManager } from "#voltis/modules/Mail/MailManager";
import { QueueFrameworkModule } from "#voltis/modules/Queue/QueueFrameworkModule";
import { InMemoryMailDriver } from "#voltis/modules/Testing/Internal/Mail/InMemoryMailDriver";

/** One tree of the config, as a case writes it. */
type ConfigTree = Readonly<Record<string, unknown>>;

/** The config trees the Mail module and its neighbours read; each has a default. */
export type MailModuleConfigTrees = {
    /** The `app` tree. */
    readonly app?: ConfigTree;

    /** The `database` tree. */
    readonly database?: ConfigTree;

    /** The `queue` tree. */
    readonly queue?: ConfigTree;

    /** The `mail` tree, or `null` to install none, as an application with no `config/mail.ts` has none. */
    readonly mail?: ConfigTree | null;
};

/** What a case states about the application the Mail module boots in. */
export type MailModuleBootOptions = MailModuleConfigTrees & {
    /**
     * The container the modules before Mail left their services on: a
     * fake database's, for an application with a database, a scanned
     * fixture tree's, or an empty one.
     */
    readonly container: ServiceContainer;

    /** Whether the application has the Events module, registered before Mail. It has, unless a case says otherwise. */
    readonly withEvents?: boolean;

    /** Whether the application has the Queue module, registered after Mail. It has, unless a case says otherwise. */
    readonly withQueue?: boolean;

    /** The Mail module to run, for a case that boots one module twice. A new one when omitted. */
    readonly mailModule?: MailFrameworkModule;
};

/** An application whose modules have registered, with the Mail module and the manager it built. */
export type RegisteredMailModule = {
    readonly container: ServiceContainer;
    readonly mailModule: MailFrameworkModule;
    readonly mail: MailManager;
};

/**
 * Runs the real Mail framework module in a test, beside the Events and
 * Queue modules, in the order an application's kernel runs them: Events
 * registers first, then Mail, then Queue, and only then does Mail boot.
 * A case states the config trees and the container; the sequence lives
 * here, so every suite that needs the module booted runs the same one.
 *
 * The config repository is the suite's own, installed before each case.
 * The module binds the `Mail` facade and other global slots, so a suite
 * that uses this resets the framework's globals after each case.
 */
export class MailModuleBoot
{
    public static readonly displayName: string = "MailModuleBoot";

    public static readonly DEFAULT_APP_CONFIG: ConfigTree = { environment: "local", url: "https://app.example.test" };

    public static readonly DEFAULT_DATABASE_CONFIG: ConfigTree = { default: "primary" };

    /** One queue connection, `database`, over the database connection `primary`, and the default. */
    public static readonly DEFAULT_QUEUE_CONFIG: ConfigTree = {
        default: "database",
        connections: { database: { driver: "database", connection: "primary" } },
    };

    /** One mailer, `log`, and a sender. */
    public static readonly DEFAULT_MAIL_CONFIG: ConfigTree = {
        default: "log",
        from: { address: "hello@example.test" },
        mailers: { log: { driver: "log" } },
    };

    /**
     * Sets the `app`, `database`, `queue` and `mail` trees on
     * `configRepository`, each to the case's or to its default, and leaves
     * `mail` unset when the case gives `null` for it.
     */
    public static installConfig(configRepository: ConfigRepository, trees: MailModuleConfigTrees = {}): void
    {
        configRepository.set("app", trees.app ?? MailModuleBoot.DEFAULT_APP_CONFIG);
        configRepository.set("database", trees.database ?? MailModuleBoot.DEFAULT_DATABASE_CONFIG);
        configRepository.set("queue", trees.queue ?? MailModuleBoot.DEFAULT_QUEUE_CONFIG);

        if (trees.mail !== null)
        {
            configRepository.set("mail", trees.mail ?? MailModuleBoot.DEFAULT_MAIL_CONFIG);
        }
    }

    /**
     * Installs the config trees and runs each module's `register()`, and
     * stops there: nothing has booted, so the Mail module has checked no
     * connection and registered no job.
     */
    public static async register(configRepository: ConfigRepository, options: MailModuleBootOptions): Promise<RegisteredMailModule>
    {
        MailModuleBoot.installConfig(configRepository, options);

        const container = options.container;
        const mailModule = options.mailModule ?? new MailFrameworkModule();

        if (options.withEvents !== false)
        {
            new EventsFrameworkModule().register(container);
        }

        mailModule.register(container);

        if (options.withQueue !== false)
        {
            new QueueFrameworkModule().register(container);
        }

        return {
            container: container,
            mailModule: mailModule,
            // The container only uses the class as a lookup token, as the
            // module's own registration does.
            mail: await container.resolve(MailManager as unknown as ServiceConstructor<MailManager>),
        };
    }

    /** Registers as `register()` does, then runs the Mail module's `boot()`. */
    public static async boot(configRepository: ConfigRepository, options: MailModuleBootOptions): Promise<RegisteredMailModule>
    {
        const registered = await MailModuleBoot.register(configRepository, options);

        await registered.mailModule.boot(registered.container);

        return registered;
    }

    /** Gives the mailer `mailerName` of `mail` an in-memory driver, and returns it, so a case reads what the module sends and closes. */
    public static async giveInMemoryDriver(mail: MailManager, mailerName: string): Promise<InMemoryMailDriver>
    {
        const driver = new InMemoryMailDriver(mailerName);

        await mail.replaceDriver(mailerName, driver);

        return driver;
    }

}
