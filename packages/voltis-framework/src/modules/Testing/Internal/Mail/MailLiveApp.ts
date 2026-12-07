import { existsSync, readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import type { JobClass } from "@voltis/modules/Job/Types/JobClass";
import type { MailHistoryConfig, MailQueueConfig, SmtpMailerConfig } from "@voltis/modules/Mail/Config/MailConfig";
import { MailManager } from "@voltis/modules/Mail/MailManager";
import type { MailClass } from "@voltis/modules/Mail/Types/MailClass";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import type { Application } from "@voltis/modules/System/Application";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import type { LiveAppBase } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import type { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";

/** What a case states about the mail live app it composes; everything else is the fixture's. */
export type MailLiveAppOptions = {
    /** The app's name in `pg_stat_activity`, unique to the case. */
    readonly applicationName: string;

    /**
     * The app's mailers, each from `LocalSmtpServer.mailerConfig()`, or a
     * port nothing listens on for a case about a closed port. Every value
     * here, in `queue` and in `history` must be plain data, since the
     * config file is written out as JSON.
     */
    readonly mailers: Readonly<Record<string, SmtpMailerConfig>>;

    /** The default mailer: the first of `mailers` when omitted. */
    readonly defaultMailer?: string;

    /** `mail.queue`: the `database` connection when omitted, so queued mail waits for a worker. */
    readonly queue?: MailQueueConfig;

    /** `mail.history`: off when omitted. */
    readonly history?: MailHistoryConfig;

    /** Files of the case's own, which go over the fixture's. */
    readonly extraOverrides?: FixtureOverrides;
};

/** A composed mail live app, and the file its mail events are written to. */
export type ComposedMailLiveApp = {
    readonly composedRoot: string;

    /** The file `RecordMailOutcomes` appends a JSON line to for each mail event, in any of the app's processes. */
    readonly outcomesFile: string;
};

/** One mail event as `RecordMailOutcomes` wrote it, with the process that dispatched it. */
export type RecordedMailOutcome = Readonly<Record<string, unknown>> & {
    readonly pid: number;
    readonly event: "sent" | "failed";
    readonly messageId: string;
};

/** A composed mail live app booted in this process, with the services a case queues, sends and installs tables through. */
export type BootedMailLiveApp = {
    readonly app: ComposedMailLiveApp;
    readonly application: Application;
    readonly mail: MailManager;
    readonly queues: QueueManager;
};

/**
 * The queue's live fixture with mail added, for the live cases that send
 * and queue mail on real Postgres and run real workers. The overrides in
 * `Mail/tests/fixtures/mail-live-app/overrides/` add a `MailProbe` module
 * with mail classes and a subscriber that writes each mail event to a
 * file; `compose()` writes the app's `config/mail.ts` from the case's
 * mailers and a `config/mailprobe.ts` naming that file. `boot()` composes
 * the app, boots it in this process and installs its tables.
 *
 * Workers are started with `QueueLiveApp.startWorker()`, and the mail
 * history's rows are read back with `historyRowsOf()`. A mail class is
 * imported from the composed root with `mailClass()`, never from the
 * committed tree, for the identity reason `QueueLiveApp.jobClass()` gives.
 * The mail events any of the app's processes dispatched are read with
 * `outcomesIn()`, `onlyOutcomeIn()` and `waitForOutcomes()`.
 */
export class MailLiveApp
{
    public static readonly displayName: string = "MailLiveApp";

    /** How long `waitForOutcomes()` waits for mail events when a case names no limit. */
    public static readonly OUTCOME_WAIT_MS: number = 15_000;

    /** Where the mail live fixture's override files are committed. */
    public static readonly OVERRIDES_BASE: LiveAppBase = {
        fixturesRootPath: fileURLToPath(new URL("../../../Mail/tests/fixtures", import.meta.url)),
        fixtureName: "mail-live-app",
    };

    /** The table the mail history is kept in when `mail.history.table` names none. */
    public static readonly HISTORY_TABLE: string = "mail_history";

    private static readonly OVERRIDE_PATHS: readonly string[] = [
        "modules/MailProbe/MailProbeModule.ts",
        "modules/MailProbe/Application/Mail/ProbeMail.ts",
        "modules/MailProbe/Application/Mail/RetryingProbeMail.ts",
        "modules/MailProbe/Application/Mail/AttachingProbeMail.ts",
        "modules/MailProbe/Application/Mail/TimingOutProbeMail.ts",
        "modules/MailProbe/Application/Mail/UnbuildableProbeMail.ts",
        "modules/MailProbe/Application/Mail/PlainProbeMail.ts",
        "modules/MailProbe/Application/Jobs/SendPlainProbeMailJob.ts",
        "modules/MailProbe/Application/Listeners/RecordMailOutcomes.ts",
    ];

    /**
     * Composes the app over the harness's coordinates. The outcomes file
     * is created empty inside the composed root, which the composer
     * removes after the case.
     */
    public static async compose(harness: LiveDatabaseHarness, options: MailLiveAppOptions): Promise<ComposedMailLiveApp>
    {
        const mailerNames = Object.keys(options.mailers);
        const defaultMailer = options.defaultMailer ?? mailerNames[0];

        if (defaultMailer === undefined)
        {
            throw new Error("MailLiveApp.compose() needs at least one mailer.");
        }

        const composedRoot = await QueueLiveApp.compose(harness, options.applicationName, {
            ...LiveApp.overridesAtTheirPaths(MailLiveApp.OVERRIDE_PATHS, MailLiveApp.OVERRIDES_BASE),
            // Holds the port of the case's own server, so it is written for each case.
            "config/mail.ts": { inlineSource: MailLiveApp.mailConfigSource(defaultMailer, options) },
            ...options.extraOverrides,
        });
        const outcomesFile = joinPath(composedRoot, "storage", "mail-outcomes.jsonl");

        // The outcomes file is inside the composed root, whose path is known
        // only once it is composed, so the config naming it is written after.
        await Bun.write(outcomesFile, "");
        await Bun.write(
            joinPath(composedRoot, "config", "mailprobe.ts"),
            `export const mailprobeConfig = { outcomesFile: ${JSON.stringify(outcomesFile)} };\n`
        );

        return { composedRoot: composedRoot, outcomesFile: outcomesFile };
    }

    /**
     * Composes the app as `compose()` does, boots it in this process
     * through `LiveApp.boot()`, so `LiveApp.installTeardown()` shuts it
     * down after the case, and installs the database queue connection's
     * tables in the harness's schema, and the mail history's table too
     * when `options.history` turns the history on.
     */
    public static async boot(harness: LiveDatabaseHarness, options: MailLiveAppOptions): Promise<BootedMailLiveApp>
    {
        const app = await MailLiveApp.compose(harness, options);
        const application = await LiveApp.boot(app.composedRoot);
        const queues = await application.container.resolve(QueueManager);
        const mail = await application.container.resolve(MailManager);

        await (await queues.tableInstallerFor("database")).install();

        if (options.history?.enabled === true)
        {
            await (await mail.historyTableInstaller()).install();
        }

        return { app: app, application: application, mail: mail, queues: queues };
    }

    /** The mail class `className` of the fixture's `MailProbe` module, as the app composed at `composedRoot` loads it. */
    public static async mailClass(composedRoot: string, className: string): Promise<MailClass>
    {
        return await MailLiveApp.probeClassIn(composedRoot, "Mail", "mail class", className) as MailClass;
    }

    /** The job class `className` of the fixture's `MailProbe` module, as the app composed at `composedRoot` loads it. */
    public static async jobClass(composedRoot: string, className: string): Promise<JobClass>
    {
        return await MailLiveApp.probeClassIn(composedRoot, "Jobs", "job", className) as JobClass;
    }

    /**
     * The class `className`, imported from the file of that name in the
     * `MailProbe` module's `Application/<folderName>/` folder of the app
     * composed at `composedRoot`. A file or an export that is not there
     * fails, naming it as `kindOfClass`.
     */
    private static async probeClassIn(composedRoot: string, folderName: string, kindOfClass: string, className: string): Promise<unknown>
    {
        const classPath = joinPath(composedRoot, "modules/MailProbe/Application", folderName, `${className}.ts`);

        if (existsSync(classPath) === false)
        {
            throw new Error(`The mail live fixture has no ${kindOfClass} '${className}'.`);
        }

        const classModule = await import(classPath) as Readonly<Record<string, unknown>>;
        const loadedClass = classModule[className];

        if (typeof loadedClass !== "function")
        {
            throw new Error(`The mail live fixture's ${className}.ts exports no class '${className}'.`);
        }

        return loadedClass;
    }

    /**
     * Every row of the mail history's table `tableName` in the harness's
     * schema, read through the harness's admin connection, oldest first,
     * with every column but the row's id and its time, so a case compares
     * whole rows with what it sent.
     */
    public static async historyRowsOf(
        harness: LiveDatabaseHarness,
        tableName: string = MailLiveApp.HISTORY_TABLE
    ): Promise<readonly Readonly<Record<string, unknown>>[]>
    {
        const result = await harness.adminExecute(
            "select message_id, mailer, status, mail_class, subject, sender, recipients, attempts, error "
            + `from ${harness.qualifiedName(tableName)} order by recorded_at, message_id`
        );

        return result.rows;
    }

    /** Every mail event written to `outcomesFile` so far, in order. A line still being written is left for a later read. */
    public static outcomesIn(outcomesFile: string): readonly RecordedMailOutcome[]
    {
        const content = readFileSync(outcomesFile, "utf-8");
        const completeLines = content.slice(0, content.lastIndexOf("\n") + 1).split("\n").filter((line) => line !== "");

        return completeLines.map((line) => JSON.parse(line) as RecordedMailOutcome);
    }

    /** The one mail event written to `outcomesFile`, failing, with every event written, when it holds none or more than one. */
    public static onlyOutcomeIn(outcomesFile: string): RecordedMailOutcome
    {
        const outcomes = MailLiveApp.outcomesIn(outcomesFile);
        const [onlyOutcome] = outcomes;

        if (onlyOutcome === undefined || outcomes.length !== 1)
        {
            throw new Error(`Expected one mail event in the outcomes file, found ${outcomes.length}: ${Bun.inspect(outcomes)}`);
        }

        return onlyOutcome;
    }

    /**
     * Waits until `outcomesFile` holds at least `count` mail events, for a
     * case whose mail is sent by another process, and returns every one
     * written by then. Fails naming the count after `ceilingMs`.
     */
    public static async waitForOutcomes(
        outcomesFile: string,
        count: number,
        ceilingMs: number = MailLiveApp.OUTCOME_WAIT_MS
    ): Promise<readonly RecordedMailOutcome[]>
    {
        await waitUntil(
            () => MailLiveApp.outcomesIn(outcomesFile).length >= count,
            `the outcomes file holds ${count} mail event(s)`,
            ceilingMs
        );

        return MailLiveApp.outcomesIn(outcomesFile);
    }

    /**
     * The source of a `config/mail.ts` with the case's mailers, the sender
     * every live fixture uses, `mail.queue` and `mail.history`, for a live
     * app of another module that sends its mail through the local server
     * too. Refuses a value that is not plain data, since it is written out
     * as JSON.
     */
    public static mailConfigSource(defaultMailer: string, options: MailLiveAppOptions): string
    {
        const mailConfig = {
            default: defaultMailer,
            from: { address: "hello@example.test", name: "Mail Probe" },
            mailers: options.mailers,
            queue: options.queue ?? { connection: "database" },
            history: options.history ?? { enabled: false },
        };

        MailLiveApp.requireWritableAsJson("mail", mailConfig);

        return `export const mailConfig = ${JSON.stringify(mailConfig, null, 4)};\n`;
    }

    /**
     * Refuses a value that would not survive being written into the config
     * file as JSON, such as a `Duration` or a `Backoff`, naming where it is.
     */
    private static requireWritableAsJson(keyPath: string, value: unknown): void
    {
        if (value === null || ["string", "number", "boolean"].includes(typeof value))
        {
            return;
        }

        if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype)
        {
            for (const [key, nestedValue] of Object.entries(value))
            {
                MailLiveApp.requireWritableAsJson(`${keyPath}.${key}`, nestedValue);
            }

            return;
        }

        throw new Error(
            `MailLiveApp writes config/mail.ts as JSON, so '${keyPath}' cannot hold a value that is not plain ` +
            "data. Leave it to its default."
        );
    }
}
