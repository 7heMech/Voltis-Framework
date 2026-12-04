import { readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { AuthManager } from "@voltis/modules/Auth/AuthManager";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { SmtpMailerConfig } from "@voltis/modules/Mail/Config/MailConfig";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { SessionManager } from "@voltis/modules/Session/SessionManager";
import type { Application } from "@voltis/modules/System/Application";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import type { LiveAppBase } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import type { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { MailLiveApp } from "@voltis/modules/Testing/Internal/Mail/MailLiveApp";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";

/** What a case states about the auth live app it composes; everything else is the fixture's. */
export type AuthLiveAppOptions = {
    /** The app's name in `pg_stat_activity`, unique to the case. */
    readonly applicationName: string;

    /**
     * The mailer every auth email is sent through, from
     * `LocalSmtpServer.mailerConfig()`, or `null` for a `log` mailer, for a
     * case that reads no mail.
     */
    readonly mailer: SmtpMailerConfig | null;

    /**
     * Whether each auth email is queued on the database connection, for a
     * worker to send, rather than sent inside the call that asks for it.
     * Sent inside the call when omitted.
     */
    readonly queuesMail?: boolean;

    /** Files of the case's own, which go over the fixture's. */
    readonly extraOverrides?: FixtureOverrides;
};

/** A composed auth live app, and the file its auth events are written to. */
export type ComposedAuthLiveApp = {
    readonly composedRoot: string;

    /** The file `AuthEventRecorder` appends a JSON line to for each auth event, in any of the app's processes. */
    readonly eventsFile: string;
};

/** One auth event as `AuthEventRecorder` wrote it, with the process that heard it. */
export type RecordedAuthEvent = {
    readonly name: string;
    readonly pid: number;

    /** The event's own fields, with a `bigint` written as its digits. */
    readonly fields: Readonly<Record<string, unknown>>;
};

/** A composed auth live app booted in this process, with its tables installed. */
export type BootedAuthLiveApp = {
    readonly app: ComposedAuthLiveApp;
    readonly application: Application;
};

/**
 * The queue's live fixture with auth added, for the live cases that sign
 * users in on real Postgres, send their mail through a local SMTP server,
 * and run real workers. The overrides in
 * `Auth/tests/fixtures/auth-live-app/overrides/` turn sessions on and add
 * an `AuthProbe` module: the users table, a mail class for each auth
 * email, routes in the shape of the shipped kit's, and a subscriber that
 * writes each auth event to a file. `compose()` writes the app's
 * `config/mail.ts` from the case's mailer and a `config/authprobe.ts`
 * naming that file.
 *
 * `boot()` composes the app, boots it in this process and installs the
 * session's, the queue's and auth's tables in the harness's schema;
 * `serve()` does the same and binds the server, for a case that drives
 * the app over a socket. `LiveApp.installTeardown()` shuts every app
 * down after its case. Workers are started with
 * `QueueLiveApp.startWorker()`, and a minified bundle is built with
 * `LiveApp.buildMinified()`.
 *
 * It is handed the case's harness and never builds one: every live file
 * names its own tag, which `LiveDatabaseHarness.test.ts` reads.
 */
export class AuthLiveApp
{
    public static readonly displayName: string = "AuthLiveApp";

    /** How long `waitForEvents()` waits for auth events when a case names no limit. */
    public static readonly EVENT_WAIT_MS: number = 15_000;

    /** Where the auth live fixture's override files are committed. */
    public static readonly OVERRIDES_BASE: LiveAppBase = {
        fixturesRootPath: fileURLToPath(new URL("../../../Auth/tests/fixtures", import.meta.url)),
        fixtureName: "auth-live-app",
    };

    private static readonly OVERRIDE_PATHS: readonly string[] = [
        "config/session.ts",
        "modules/AuthProbe/AuthProbeModule.ts",
        "modules/AuthProbe/Infrastructure/Persistence/Schema/UsersTable.ts",
        "modules/AuthProbe/Interface/Routes/auth-probe.routes.ts",
        "modules/AuthProbe/Application/Listeners/AuthEventRecorder.ts",
        "modules/AuthProbe/Application/Mail/ProbePasswordResetMail.ts",
        "modules/AuthProbe/Application/Mail/ProbeFirstPasswordMail.ts",
        "modules/AuthProbe/Application/Mail/ProbeEmailVerificationMail.ts",
        "modules/AuthProbe/Application/Mail/ProbeMagicLinkMail.ts",
        "modules/AuthProbe/Application/Mail/ProbeEmailChangeCodeMail.ts",
        "modules/AuthProbe/Application/Mail/ProbeEmailChangeNoticeMail.ts",
    ];

    /**
     * Composes the app over the harness's coordinates. The events file is
     * created empty inside the composed root, which the composer removes
     * after the case.
     */
    public static async compose(harness: LiveDatabaseHarness, options: AuthLiveAppOptions): Promise<ComposedAuthLiveApp>
    {
        const authConfigVariant = options.queuesMail === true ? "config/auth-queued.ts" : "config/auth-direct.ts";
        const composedRoot = await QueueLiveApp.compose(harness, options.applicationName, {
            ...LiveApp.overridesAtTheirPaths(AuthLiveApp.OVERRIDE_PATHS, AuthLiveApp.OVERRIDES_BASE),
            "config/auth.ts": { copyFrom: LiveApp.overridePath(authConfigVariant, AuthLiveApp.OVERRIDES_BASE) },
            // Holds the port of the case's own mail server, so it is written for each case.
            "config/mail.ts": { inlineSource: AuthLiveApp.mailConfigSource(options) },
            ...options.extraOverrides,
        });
        const eventsFile = joinPath(composedRoot, "storage", "auth-events.jsonl");

        // The events file is inside the composed root, whose path is known
        // only once it is composed, so the config naming it is written after.
        await Bun.write(eventsFile, "");
        await Bun.write(
            joinPath(composedRoot, "config", "authprobe.ts"),
            `export const authprobeConfig = { eventsFile: ${JSON.stringify(eventsFile)} };\n`
        );

        return { composedRoot: composedRoot, eventsFile: eventsFile };
    }

    /** Composes the app, boots it in this process through `LiveApp.boot()`, and installs its tables. */
    public static async boot(harness: LiveDatabaseHarness, options: AuthLiveAppOptions): Promise<BootedAuthLiveApp>
    {
        const app = await AuthLiveApp.compose(harness, options);
        const application = await LiveApp.boot(app.composedRoot);

        await AuthLiveApp.installTables(harness, application);

        return { app: app, application: application };
    }

    /** As `boot()`, and binds the app's server, at `application.serverUrl`. */
    public static async serve(harness: LiveDatabaseHarness, options: AuthLiveAppOptions): Promise<BootedAuthLiveApp>
    {
        const booted = await AuthLiveApp.boot(harness, options);

        booted.application.run();

        return booted;
    }

    /**
     * Installs the tables an app that signs users in needs, as the
     * shipped apps' set-up commands do: the session's, the database queue
     * connection's, and the users table with auth's three tables of links
     * and codes. `auth:install-tables` creates the framework's columns of
     * the users table, so the fixture's own two are added after it, as
     * the starter kit's `users:install` adds the app's.
     */
    public static async installTables(harness: LiveDatabaseHarness, application: Application): Promise<void>
    {
        // The container only uses these classes as lookup tokens, as their
        // modules' own registrations do.
        const sessions = await application.container.resolve(SessionManager as unknown as ServiceConstructor<SessionManager>);
        const queues = await application.container.resolve(QueueManager);
        const auth = await application.container.resolve(AuthManager as unknown as ServiceConstructor<AuthManager>);

        await (await sessions.tableInstaller()).install();
        await (await queues.tableInstallerFor("database")).install();
        await (await auth.tableInstaller()).install();
        await harness.adminExecuteRaw(
            `alter table ${harness.qualifiedName("users")} add column if not exists first_name text not null, add column if not exists last_name text`
        );
    }

    /** Every auth event written to `eventsFile` so far, in order. A line still being written is left for a later read. */
    public static eventsIn(eventsFile: string): readonly RecordedAuthEvent[]
    {
        const content = readFileSync(eventsFile, "utf-8");
        const completeLines = content.slice(0, content.lastIndexOf("\n") + 1).split("\n").filter((line) => line !== "");

        return completeLines.map((line) => JSON.parse(line) as RecordedAuthEvent);
    }

    /**
     * Waits until `eventsFile` holds at least `count` auth events, for a
     * case whose events another process dispatched, and returns every one
     * written by then. Fails naming the count after `ceilingMs`.
     */
    public static async waitForEvents(
        eventsFile: string,
        count: number,
        ceilingMs: number = AuthLiveApp.EVENT_WAIT_MS
    ): Promise<readonly RecordedAuthEvent[]>
    {
        await waitUntil(
            () => AuthLiveApp.eventsIn(eventsFile).length >= count,
            `the events file holds ${count} auth event(s)`,
            ceilingMs
        );

        return AuthLiveApp.eventsIn(eventsFile);
    }

    private static mailConfigSource(options: AuthLiveAppOptions): string
    {
        if (options.mailer === null)
        {
            return 'export const mailConfig = { default: "log", from: { address: "hello@example.test" }, mailers: { log: { driver: "log" } } };\n';
        }

        return MailLiveApp.mailConfigSource("local", {
            applicationName: options.applicationName,
            mailers: { local: options.mailer },
        });
    }
}
