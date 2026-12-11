import { afterEach, describe, expect, test } from "bun:test";
import { AuthSettings } from "#voltis/modules/Auth/AuthSettings";
import { AuthInstallationGap } from "#voltis/modules/Auth/Enums/AuthInstallationGap";
import type { AuthInstallationGapReport } from "#voltis/modules/Auth/Types/AuthInstallationGapReport";
import type { AuthInstallationStatus } from "#voltis/modules/Auth/Types/AuthInstallationStatus";
import type { AuthManager } from "#voltis/modules/Auth/AuthManager";
import type { AuthFrameworkModule } from "#voltis/modules/Auth/AuthFrameworkModule";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { ConnectionFailedError } from "#voltis/modules/Database/Errors/ConnectionFailedError";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { getGlobalLogger } from "#voltis/modules/Logging/GlobalLoggerAccessor";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { authConfig } from "#voltis/modules/Testing/Internal/Auth/AuthFixtureDefaults";
import { AuthModuleBoot } from "#voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { AuthTableCatalogue } from "#voltis/modules/Testing/Internal/Auth/AuthTableCatalogue";
import { AuthTestWiring } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { installTestConfigRepository } from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { FakeDatabase } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";
import { FakeSearchPathCatalogue } from "#voltis/modules/Testing/Internal/Database/FakeSearchPathCatalogue";
import { RolledBackTransaction } from "#voltis/modules/Testing/Internal/Database/RolledBackTransaction";
import type { FakeCatalogueRelation } from "#voltis/modules/Testing/Internal/Database/FakeSearchPathCatalogue";
import { flushTestLogger, installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { resetFrameworkGlobals } from "#voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * `Auth.installationStatus()`, which tells an app's developer what is
 * left to set up before anyone can sign in, and stands in for
 * migrations until the framework has them. A page asks it at every
 * load, so it must answer rather than throw when the database is
 * missing or out of reach, say nothing of where the database is, log
 * an outage once, and read the tables only until it has once found
 * everything in place outside any transaction.
 *
 * The module is booted through `AuthModuleBoot` over a fake database
 * whose catalogue each case states, as a database with those tables
 * would answer the inspector, so each gap is shown alone and beside the
 * others, in the order an app puts them right.
 */

/** The names of the three tables of links and codes, as the defaults give them. */
const TABLE_NAMES = AuthSettings.fromConfig(authConfig).tableNames;

/** The mail tree with no default sender, as an app that left `MAIL_FROM_ADDRESS` unset has it. */
const MAIL_CONFIG_WITH_NO_SENDER = { default: "log", mailers: { log: { driver: "log" } } };

/** The two commands an entry can name. */
const INSTALL_SESSION_TABLE = "bun voltis session:install-table";
const INSTALL_AUTH_TABLES = "bun voltis auth:install-tables";

/** An app booted for a case, and what the case changes and reads about it. */
type InspectedApp = {
    readonly auth: AuthManager;
    readonly database: FakeDatabase;
    readonly log: CapturingTransport;

    /** Replaces what the database holds, as a command run while the app is up would. */
    readonly holdOnly: (relations: readonly FakeCatalogueRelation[]) => void;
};

/** What each case's app needs, beside the relations the database holds. */
type InspectedAppOptions = {
    /** Whether the app keeps sessions. It does, unless a case says otherwise. */
    readonly keepsSessions?: boolean;

    /** Whether `session.enabled` is on in an app that has the Session module. It is, unless a case says otherwise. */
    readonly sessionsEnabled?: boolean;

    /** Whether a module called `Auth.configure()`. One did, unless a case says otherwise. */
    readonly configuresAuth?: boolean;

    /** Whether `config/database.ts` names a default connection. It does, unless a case says otherwise. */
    readonly hasDefaultConnection?: boolean;

    /** The `mail` tree. The boot's default, which names a sender, when omitted. */
    readonly mail?: Readonly<Record<string, unknown>>;

    /** Whether the app names its mail classes. It names all six, unless a case says otherwise. */
    readonly namesMailClasses?: boolean;
};

const bootedApps: { readonly authModule: AuthFrameworkModule; readonly container: ServiceContainer; readonly database: FakeDatabase }[] = [];

afterEach(async () =>
{
    for (const bootedApp of bootedApps.splice(0))
    {
        await bootedApp.authModule.shutdown(bootedApp.container);
        await bootedApp.database.release();
    }

    resetFrameworkGlobals();
});

/** Everything signing in needs: the session table, and auth's tables with the app's own columns. */
function everyTable(): FakeCatalogueRelation[]
{
    return [AuthTableCatalogue.sessionTable(), ...AuthTableCatalogue.authTables(TestUsersTable.bigint, { withOwnColumns: true })];
}

/** The Auth module booted beside the session's services and Mail, over a database holding `relations`. */
async function bootOver(relations: readonly FakeCatalogueRelation[], options: InspectedAppOptions = {}): Promise<InspectedApp>
{
    const configRepository = installTestConfigRepository();
    const capturingLogger = installCapturingLogger();

    // An outage after the first is logged at debug level on a framework
    // channel, so both of the logger's gates are opened to see it.
    getGlobalLogger().setLevel(LogLevel.DEBUG).setFrameworkLevel(LogLevel.DEBUG);

    const database = FakeDatabase.bind(options.hasDefaultConnection === false ? { defaultConnection: null } : {});
    let catalogue = new FakeSearchPathCatalogue(relations);

    database.answerUnmatchedStatementsWith((statement) => catalogue.answer(statement));

    const booted = await AuthModuleBoot.boot(configRepository, {
        container: database.container,
        databaseManager: database.manager,
        ...(options.keepsSessions === false ? { sessions: null } : {}),
        ...(options.sessionsEnabled === false ? { sessionsEnabled: false } : {}),
        ...(options.mail === undefined ? {} : { mail: options.mail }),
    });

    bootedApps.push({ authModule: booted.authModule, container: booted.container, database: database });

    if (options.configuresAuth !== false)
    {
        booted.auth.configure({
            users: TestUsersTable.forAuthConfigure(TestUsersTable.bigint),
            mail: options.namesMailClasses === false ? {} : AuthTestWiring.FIXTURE_MAIL_CLASSES,
        });
    }

    return {
        auth: booted.auth,
        database: database,
        log: capturingLogger.transport,
        holdOnly: (heldRelations) =>
        {
            catalogue = new FakeSearchPathCatalogue(heldRelations);
        },
    };
}

/** The entries of a status that is not installed. Fails loud when it says everything is installed. */
function missingOf(status: AuthInstallationStatus): readonly AuthInstallationGapReport[]
{
    if (status.installed)
    {
        throw new Error("Expected the status to name what is missing, and it said everything is installed.");
    }

    return status.missing;
}

/** The gaps a status names, in its order. */
function gapsOf(status: AuthInstallationStatus): readonly string[]
{
    return missingOf(status).map((entry) => entry.gap);
}

/** The one entry of `gap` a status names. */
function entryOf(status: AuthInstallationStatus, gap: AuthInstallationGap): AuthInstallationGapReport
{
    const entry = missingOf(status).find((candidate) => candidate.gap === gap);

    if (entry === undefined)
    {
        throw new Error(`Expected an entry for '${gap}', and the status named ${gapsOf(status).join(", ")}.`);
    }

    return entry;
}

/** The Auth channel's records at `level`, once the logger has written everything it was handed. */
async function authRecordsAt(app: InspectedApp, level: LogLevel): Promise<readonly { readonly message: string; readonly context: Readonly<Record<string, unknown>> }[]>
{
    await flushTestLogger();

    return app.log.records().filter((record) => record.channel === "Auth" && record.level === level);
}

describe("Auth.installationStatus() — the tables", () =>
{
    test("in a database with none of its tables, it is not installed, naming the session table, the users table and the tables of links and codes, in that order", async () =>
    {
        const app = await bootOver([]);

        const status = await app.auth.installationStatus();

        expect(gapsOf(status)).toEqual([AuthInstallationGap.SessionsTable, AuthInstallationGap.UsersTable, AuthInstallationGap.TokenTables]);
        expect(entryOf(status, AuthInstallationGap.SessionsTable).summary).toBe("The session table 'sessions' does not exist.");
        expect(entryOf(status, AuthInstallationGap.UsersTable).summary).toBe("The users table 'users' does not exist.");
        expect(entryOf(status, AuthInstallationGap.TokenTables).summary).toBe(
            `The table '${TABLE_NAMES.resetTokens}' does not exist. The table '${TABLE_NAMES.magicLinks}' does not exist. ` +
            `The table '${TABLE_NAMES.verificationCodes}' does not exist.`
        );
    });

    test("each entry is a gap, a sentence and a command, and the commands are the two install commands", async () =>
    {
        const app = await bootOver([]);

        const missing = missingOf(await app.auth.installationStatus());

        expect(missing.every((entry) => Object.keys(entry).sort().join(",") === "command,gap,summary")).toBe(true);
        expect(missing.every((entry) => entry.summary.endsWith("."))).toBe(true);
        expect(missing.map((entry) => entry.command)).toEqual([INSTALL_SESSION_TABLE, INSTALL_AUTH_TABLES, INSTALL_AUTH_TABLES]);
    });

    test("once auth:install-tables has run, the users table lacks the app's own columns, each named, and no command adds them", async () =>
    {
        const app = await bootOver([AuthTableCatalogue.sessionTable(), ...AuthTableCatalogue.authTables(TestUsersTable.bigint)]);

        const status = await app.auth.installationStatus();

        expect(missingOf(status)).toEqual([{
            gap: AuthInstallationGap.UsersTableColumns,
            summary: "The users table 'users' lacks columns its declaration has: first_name, last_name. They are the app's own, " +
                "which auth:install-tables does not create: add them with the app's own install command or a migration in " +
                "database/migrations/.",
            command: null,
        }]);
    });

    test("with the app's own columns added, only the session table is left", async () =>
    {
        const app = await bootOver(AuthTableCatalogue.authTables(TestUsersTable.bigint, { withOwnColumns: true }));

        expect(gapsOf(await app.auth.installationStatus())).toEqual([AuthInstallationGap.SessionsTable]);
    });

    test("with everything in place, it answers { installed: true } and nothing else", async () =>
    {
        const app = await bootOver(everyTable());

        expect(await app.auth.installationStatus()).toEqual({ installed: true });
    });

    test("one table of links missing is named alone, in the tables' entry", async () =>
    {
        const app = await bootOver([AuthTableCatalogue.sessionTable(), ...AuthTableCatalogue.authTables(TestUsersTable.bigint, { leftOut: ["magicLinks"], withOwnColumns: true })]);

        const status = await app.auth.installationStatus();

        expect(missingOf(status)).toEqual([{
            gap: AuthInstallationGap.TokenTables,
            summary: `The table '${TABLE_NAMES.magicLinks}' does not exist.`,
            command: INSTALL_AUTH_TABLES,
        }]);
    });

    test("a users table of another shape under the table's name is named as something that is not the users table the command creates", async () =>
    {
        const usersWithoutTheHash = AuthTableCatalogue.authTables(TestUsersTable.bigint, { withOwnColumns: true }).map((relation) => relation.tableName === "users"
            ? { ...relation, columns: relation.columns.filter((column) => column.name !== "password_hash") }
            : relation);
        const app = await bootOver([AuthTableCatalogue.sessionTable(), ...usersWithoutTheHash]);

        const status = await app.auth.installationStatus();

        expect(missingOf(status)).toEqual([{
            gap: AuthInstallationGap.UsersTable,
            summary: "The name 'users' reaches something that is not the users table the command creates. The command says what is wrong with it.",
            command: INSTALL_AUTH_TABLES,
        }]);
    });
});

describe("Auth.installationStatus() — what it remembers", () =>
{
    test("a yes is remembered for as long as the app runs, so an installed app reads its tables once", async () =>
    {
        const app = await bootOver(everyTable());

        await app.auth.installationStatus();

        const statementsAfterTheYes = app.database.statements().length;

        // The tables are gone, and the app goes on saying yes without asking.
        app.holdOnly([]);

        expect(await app.auth.installationStatus()).toEqual({ installed: true });
        expect(app.database.statements()).toHaveLength(statementsAfterTheYes);
    });

    test("a yes read inside a transaction that rolls back is not remembered, since the rollback can remove the tables it read: the next call reads again and names them", async () =>
    {
        const app = await bootOver(everyTable());
        const connectionName = app.database.manager.defaultConnectionName();

        const insideTheTransaction = await RolledBackTransaction.run(app.database.manager, connectionName, async () =>
        {
            return await app.auth.installationStatus();
        });

        // The rollback removed the tables the transaction had created.
        app.holdOnly([]);

        expect(insideTheTransaction).toEqual({ installed: true });
        expect(gapsOf(await app.auth.installationStatus())).toEqual([
            AuthInstallationGap.SessionsTable,
            AuthInstallationGap.UsersTable,
            AuthInstallationGap.TokenTables,
        ]);
    });

    test("a yes read inside a transaction that commits is not remembered either, and the next yes, read outside any transaction, is", async () =>
    {
        const app = await bootOver(everyTable());

        await app.database.manager.connection().transaction(async () => await app.auth.installationStatus());

        const statementsBeforeTheReadOutside = app.database.statements().length;

        expect(await app.auth.installationStatus()).toEqual({ installed: true });

        const statementsAfterTheReadOutside = app.database.statements().length;

        app.holdOnly([]);

        expect(statementsAfterTheReadOutside).toBeGreaterThan(statementsBeforeTheReadOutside);
        expect(await app.auth.installationStatus()).toEqual({ installed: true });
        expect(app.database.statements()).toHaveLength(statementsAfterTheReadOutside);
    });

    test("a no is read again at every call, so running the install while the app is up turns it into a yes", async () =>
    {
        const app = await bootOver([]);

        const beforeTheInstall = await app.auth.installationStatus();

        app.holdOnly(everyTable());

        expect(beforeTheInstall.installed).toBe(false);
        expect(await app.auth.installationStatus()).toEqual({ installed: true });
    });

    test("a new boot reads again, and names the table that has gone since an earlier boot said yes", async () =>
    {
        const earlierApp = await bootOver(everyTable());

        expect(await earlierApp.auth.installationStatus()).toEqual({ installed: true });

        const laterApp = await bootOver([AuthTableCatalogue.sessionTable(), ...AuthTableCatalogue.authTables(TestUsersTable.bigint, { leftOut: ["users"], withOwnColumns: true })]);

        expect(gapsOf(await laterApp.auth.installationStatus())).toEqual([AuthInstallationGap.UsersTable]);
    });
});

describe("Auth.installationStatus() — the settings and the database", () =>
{
    test("in an app with no default connection, `database-not-configured` comes first, answered and not thrown, and the sessions setting is still said", async () =>
    {
        const app = await bootOver([], { keepsSessions: false, hasDefaultConnection: false });

        const status = await app.auth.installationStatus();

        expect(missingOf(status)[0]).toEqual({
            gap: AuthInstallationGap.DatabaseNotConfigured,
            summary: "The app has no database: config/database.ts names no default connection.",
            command: null,
        });
        expect(gapsOf(status)).toEqual([AuthInstallationGap.DatabaseNotConfigured, AuthInstallationGap.SessionsDisabled]);
    });

    test("with a database that cannot be reached, `database-unreachable` is the one entry, answered and not thrown", async () =>
    {
        const app = await bootOver(everyTable());

        app.database.driver.scriptConnectFailure(new ConnectionFailedError("db.internal:5432/app_db", "connection refused"));

        const status = await app.auth.installationStatus();

        expect(missingOf(status)).toEqual([{
            gap: AuthInstallationGap.DatabaseUnreachable,
            summary: "The database could not be reached. The server's log has the reason.",
            command: null,
        }]);
    });

    test("an unreachable database's entry says nothing of where the database is, and the reason is logged on the Auth channel", async () =>
    {
        const app = await bootOver(everyTable());

        app.database.driver.scriptConnectFailure(new ConnectionFailedError("db.internal:5432/app_db", "connection refused"));

        const entry = entryOf(await app.auth.installationStatus(), AuthInstallationGap.DatabaseUnreachable);
        const warnings = await authRecordsAt(app, LogLevel.WARN);

        expect(entry.summary).not.toContain("db.internal");
        expect(entry.summary).not.toContain("connection refused");
        expect(warnings).toHaveLength(1);
        expect(warnings[0]?.message).toStartWith("Auth could not read whether its tables are installed, because the database could not be reached.");
        expect(String(warnings[0]?.context["error"])).toContain("connection refused");
    });

    test("an outage is warned of once, logged at debug level while it lasts, and warned of again after a read that reached the database", async () =>
    {
        const app = await bootOver([]);
        const outage = new ConnectionFailedError("db.internal:5432/app_db", "connection refused");

        app.database.driver.scriptConnectFailure(outage);
        await app.auth.installationStatus();
        await app.auth.installationStatus();
        app.database.driver.scriptConnectFailure(null);
        await app.auth.installationStatus();

        // The read that reached the database left a connection in the
        // pool, so the second outage ends it too.
        app.database.driver.scriptConnectFailure(outage);

        for (const openConnection of app.database.connections)
        {
            openConnection.simulateDeath();
        }

        const secondOutage = await app.auth.installationStatus();

        expect(gapsOf(secondOutage)).toEqual([AuthInstallationGap.DatabaseUnreachable]);

        expect(await authRecordsAt(app, LogLevel.WARN)).toHaveLength(2);
        expect(await authRecordsAt(app, LogLevel.DEBUG)).toHaveLength(1);
    });

    test("a statement the database refuses is thrown, since it is not an outage", async () =>
    {
        const app = await bootOver(everyTable());
        const refusal = new QueryExecutionError("permission denied for table pg_class", { sqlState: "42501", sql: "select", parameterCount: 1 });

        app.database.prepareEachConnection((connection) =>
        {
            connection.scriptFailureFor("to_regclass($1) as relation_id", refusal);
        });

        expect(await FailureCapture.rejection(async () => await app.auth.installationStatus())).toBe(refusal);
    });

    test("in an app that never called Auth.configure(), `auth-not-configured` is answered and not thrown, and the session table is still read", async () =>
    {
        const app = await bootOver([], { configuresAuth: false });

        const status = await app.auth.installationStatus();

        expect(gapsOf(status)).toEqual([AuthInstallationGap.AuthNotConfigured, AuthInstallationGap.SessionsTable]);
        expect(entryOf(status, AuthInstallationGap.AuthNotConfigured)).toEqual({
            gap: AuthInstallationGap.AuthNotConfigured,
            summary: "No module has named the app's users table: call Auth.configure({ users }) in the boot() of the module that declares it.",
            command: null,
        });
    });

    test("with sessions turned off, `sessions-disabled` names the setting, and no session table is asked for", async () =>
    {
        const app = await bootOver(AuthTableCatalogue.authTables(TestUsersTable.bigint, { withOwnColumns: true }), { keepsSessions: false });

        const status = await app.auth.installationStatus();

        expect(missingOf(status)).toEqual([{
            gap: AuthInstallationGap.SessionsDisabled,
            summary: "Sessions are turned off, and a signed-in user is kept in one: set session.enabled to true in config/session.ts.",
            command: null,
        }]);
    });

    test("with the Session module there and session.enabled turned off, `sessions-disabled` is the one gap, and the session table is never inspected", async () =>
    {
        // The database holds no session table, so reading it would add a
        // `sessions-table` gap beside the one this case expects.
        const app = await bootOver(AuthTableCatalogue.authTables(TestUsersTable.bigint, { withOwnColumns: true }), { sessionsEnabled: false });

        const status = await app.auth.installationStatus();

        expect(gapsOf(status)).toEqual([AuthInstallationGap.SessionsDisabled]);
    });

    test("in an app that sends auth mail with no default sender, `mail-sender` comes last", async () =>
    {
        const app = await bootOver([], { mail: MAIL_CONFIG_WITH_NO_SENDER });

        const status = await app.auth.installationStatus();

        expect(gapsOf(status)).toEqual([
            AuthInstallationGap.SessionsTable,
            AuthInstallationGap.UsersTable,
            AuthInstallationGap.TokenTables,
            AuthInstallationGap.MailSender,
        ]);
        expect(entryOf(status, AuthInstallationGap.MailSender).summary).toContain("Set MAIL_FROM_ADDRESS.");
    });

    test("an app that names no mail class sends no auth email, so needs no sender for one", async () =>
    {
        const app = await bootOver(everyTable(), { mail: MAIL_CONFIG_WITH_NO_SENDER, namesMailClasses: false });

        expect(await app.auth.installationStatus()).toEqual({ installed: true });
    });

    test("every gap at once comes in the order an app puts them right: the database, the settings, then the mail sender", async () =>
    {
        const app = await bootOver([], { keepsSessions: false, hasDefaultConnection: false, mail: MAIL_CONFIG_WITH_NO_SENDER });

        expect(gapsOf(await app.auth.installationStatus())).toEqual([
            AuthInstallationGap.DatabaseNotConfigured,
            AuthInstallationGap.SessionsDisabled,
            AuthInstallationGap.MailSender,
        ]);
    });
});
