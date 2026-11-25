import { existsSync, readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import type { MailHistoryConfig, MailQueueConfig, SmtpMailerConfig } from "@voltis/modules/Mail/Config/MailConfig";
import type { MailClass } from "@voltis/modules/Mail/Types/MailClass";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import type { LiveAppBase } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import type { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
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

/**
 * The queue's live fixture with mail added, for the live cases that send
 * and queue mail on real Postgres and run real workers. The overrides in
 * `Mail/tests/fixtures/mail-live-app/overrides/` add a `MailProbe` module
 * with mail classes and a subscriber that writes each mail event to a
 * file; `compose()` writes the app's `config/mail.ts` from the case's
 * mailers and a `config/mailprobe.ts` naming that file.
 *
 * Workers are started with `QueueLiveApp.startWorker()`. A mail class is
 * imported from the composed root with `mailClass()`, never from the
 * committed tree, for the identity reason `QueueLiveApp.jobClass()` gives.
 */
export class MailLiveApp
{
    public static readonly displayName: string = "MailLiveApp";

    /** Where the mail live fixture's override files are committed. */
    public static readonly OVERRIDES_BASE: LiveAppBase = {
        fixturesRootPath: fileURLToPath(new URL("../../../Mail/tests/fixtures", import.meta.url)),
        fixtureName: "mail-live-app",
    };

    private static readonly OVERRIDE_PATHS: readonly string[] = [
        "modules/MailProbe/MailProbeModule.ts",
        "modules/MailProbe/Application/Mail/ProbeMail.ts",
        "modules/MailProbe/Application/Mail/RetryingProbeMail.ts",
        "modules/MailProbe/Application/Mail/AttachingProbeMail.ts",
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

    /** The mail class `className` of the fixture's `MailProbe` module, as the app composed at `composedRoot` loads it. */
    public static async mailClass(composedRoot: string, className: string): Promise<MailClass>
    {
        const mailPath = joinPath(composedRoot, "modules/MailProbe/Application/Mail", `${className}.ts`);

        if (existsSync(mailPath) === false)
        {
            throw new Error(`The mail live fixture has no mail class '${className}'.`);
        }

        const mailModule = await import(mailPath) as Readonly<Record<string, unknown>>;
        const mailClass = mailModule[className];

        if (typeof mailClass !== "function")
        {
            throw new Error(`The mail live fixture's ${className}.ts exports no class '${className}'.`);
        }

        return mailClass as MailClass;
    }

    /** Every mail event written to `outcomesFile` so far, in order. A line still being written is left for a later read. */
    public static outcomesIn(outcomesFile: string): readonly RecordedMailOutcome[]
    {
        const content = readFileSync(outcomesFile, "utf-8");
        const completeLines = content.slice(0, content.lastIndexOf("\n") + 1).split("\n").filter((line) => line !== "");

        return completeLines.map((line) => JSON.parse(line) as RecordedMailOutcome);
    }

    private static mailConfigSource(defaultMailer: string, options: MailLiveAppOptions): string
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
