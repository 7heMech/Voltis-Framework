import { AuthInstallationGap } from "@voltis/modules/Auth/Enums/AuthInstallationGap";
import type { AuthDatabaseSource } from "@voltis/modules/Auth/Internal/AuthDatabaseSource";
import type { ConfiguredAuth } from "@voltis/modules/Auth/Internal/ConfiguredAuth";
import type { AuthInstallationGapReport } from "@voltis/modules/Auth/Types/AuthInstallationGapReport";
import type { AuthInstallationStatus } from "@voltis/modules/Auth/Types/AuthInstallationStatus";
import type { AuthTableNames } from "@voltis/modules/Auth/Types/AuthTableNames";
import type { AuthTableState } from "@voltis/modules/Auth/Types/AuthTableState";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { ConnectionAcquireTimeoutError } from "@voltis/modules/Database/Errors/ConnectionAcquireTimeoutError";
import { ConnectionFailedError } from "@voltis/modules/Database/Errors/ConnectionFailedError";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { DatabaseNotConfiguredError } from "@voltis/modules/Database/Errors/DatabaseNotConfiguredError";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { SessionManager } from "@voltis/modules/Session/SessionManager";

/**
 * Reads whether everything signing in needs is in place, for
 * `Auth.installationStatus()`: a database, the session table, the
 * app's users table with every column its declaration has, the three
 * tables of links and codes, and a default mail sender when the app
 * sends auth emails. Each thing that is missing is named, with the
 * console command that puts it right when there is one.
 *
 * Nothing creates or checks these tables but the install commands, so
 * an app's pages ask here whether those commands have been run, and
 * show what is left to do when they have not.
 *
 * - **A database that cannot be reached is an answer, never a thrown
 *   error.** The answer says only that the database could not be
 *   reached. The reason is logged on the `Auth` channel as a warning the
 *   first time, and at debug level for every read after it until the
 *   database is reached again, since a page that asks at every load
 *   would otherwise log one warning per visitor for as long as it is
 *   down.
 * - **A yes is remembered** for as long as this object lives, which is
 *   one boot, so an installed app reads its tables' shapes once. A no
 *   is read again at every call, since what puts it right is run while
 *   the app is up.
 * - **A yes read inside a transaction is answered and not remembered.**
 *   The tables are then read through that transaction, so they may be
 *   tables it created, and a rollback would remove them. The next call
 *   reads again.
 *
 * It holds that one yes and whether the database was last out of reach,
 * and nothing about any request or any user.
 */
export class AuthInstallationInspector
{
    public static readonly displayName: string = "AuthInstallationInspector";

    private static readonly INSTALL_AUTH_TABLES_COMMAND: string = "bun voltis auth:install-tables";

    private static readonly INSTALL_SESSION_TABLE_COMMAND: string = "bun voltis session:install-table";

    /**
     * The container only uses this class as a lookup token and never
     * calls `new` on it. The cast bridges the strict variance on the
     * constructor signature.
     */
    private static readonly SESSION_MANAGER_TOKEN: ServiceConstructor<SessionManager> =
        SessionManager as unknown as ServiceConstructor<SessionManager>;

    /** Whether an earlier read found nothing missing. */
    private isKnownToBeInstalled: boolean = false;

    /** Whether the last read could not reach the database, so its warning has been logged. */
    private wasDatabaseUnreachable: boolean = false;

    public constructor(
        private readonly configuredAuth: ConfiguredAuth,
        private readonly container: ServiceContainer,
        private readonly database: AuthDatabaseSource,
        private readonly tableNames: AuthTableNames,
        private readonly areSessionsEnabled: boolean,
        private readonly hasDefaultMailSender: boolean
    ) {}

    public async inspect(): Promise<AuthInstallationStatus>
    {
        if (this.isKnownToBeInstalled)
        {
            return { installed: true };
        }

        const missing = await this.findGaps();

        if (missing.length > 0)
        {
            return { installed: false, missing: missing };
        }

        this.isKnownToBeInstalled = await this.isOutsideAnyTransaction();

        return { installed: true };
    }

    /**
     * Whether no transaction runs around the calling code, so the
     * tables just read are tables that stand.
     */
    private async isOutsideAnyTransaction(): Promise<boolean>
    {
        const transactionsAroundCall = await this.database.transactionPlacementFor(null);

        return transactionsAroundCall.outcome === "none";
    }

    /**
     * Everything that is missing, in the order an app's developer puts
     * it right: the database first, since no table can be read without
     * one, then the users table's declaration and the sessions setting,
     * the tables, and the mail sender.
     */
    private async findGaps(): Promise<readonly AuthInstallationGapReport[]>
    {
        const databaseAndTableGaps = await this.findDatabaseAndTableGaps();

        const declarationGaps: readonly AuthInstallationGapReport[] = this.configuredAuth.isConfigured
            ? []
            : [{
                gap: AuthInstallationGap.AuthNotConfigured,
                summary: "No module has named the app's users table: call Auth.configure({ users }) in the boot() of " +
                    "the module that declares it.",
                command: null,
            }];

        // Sessions that are turned off are a setting, said whether or not
        // the database could be read. An app with sessions on and no
        // database never boots, so this is the one entry that can stand
        // beside a database that is not configured.
        const sessionSettingGaps: readonly AuthInstallationGapReport[] = this.keepsSessions()
            ? []
            : [{
                gap: AuthInstallationGap.SessionsDisabled,
                summary: "Sessions are turned off, and a signed-in user is kept in one: set session.enabled to true in config/session.ts.",
                command: null,
            }];

        // An app that names no mail class sends no auth email, and needs no sender for one.
        const sendsAuthMailWithNoSender = this.configuredAuth.mailClasses.size > 0 && this.hasDefaultMailSender === false;

        const mailSenderGaps: readonly AuthInstallationGapReport[] = sendsAuthMailWithNoSender
            ? [{
                gap: AuthInstallationGap.MailSender,
                summary: "config/mail.ts names no default sender in mail.from, so an auth email whose mail class has no " +
                    "from() of its own cannot be sent. Set MAIL_FROM_ADDRESS.",
                command: null,
            }]
            : [];

        return [
            ...databaseAndTableGaps.database,
            ...declarationGaps,
            ...sessionSettingGaps,
            ...databaseAndTableGaps.tables,
            ...mailSenderGaps,
        ];
    }

    /**
     * What the database lacks: the database itself, or the tables. A
     * database that is not configured, or cannot be reached, is the
     * one entry, since no table can then be read.
     */
    private async findDatabaseAndTableGaps(): Promise<{
        readonly database: readonly AuthInstallationGapReport[];
        readonly tables: readonly AuthInstallationGapReport[];
    }>
    {
        try
        {
            const sessionTableGaps = this.keepsSessions() ? await this.findSessionTableGaps() : [];
            const authTableGaps = this.configuredAuth.isConfigured ? await this.findAuthTableGaps() : [];

            this.wasDatabaseUnreachable = false;

            return { database: [], tables: [...sessionTableGaps, ...authTableGaps] };
        }
        catch (databaseFailure)
        {
            if (databaseFailure instanceof DatabaseNotConfiguredError)
            {
                return {
                    database: [{
                        gap: AuthInstallationGap.DatabaseNotConfigured,
                        summary: "The app has no database: config/database.ts names no default connection.",
                        command: null,
                    }],
                    tables: [],
                };
            }

            if (AuthInstallationInspector.isConnectionFailure(databaseFailure) === false)
            {
                throw databaseFailure;
            }

            this.reportUnreachableDatabase(databaseFailure);

            return {
                database: [{
                    gap: AuthInstallationGap.DatabaseUnreachable,
                    summary: "The database could not be reached. The server's log has the reason.",
                    command: null,
                }],
                tables: [],
            };
        }
    }

    /**
     * Logs why the database could not be reached: as a warning when the
     * read before reached it, and at debug level while it stays out of
     * reach.
     */
    private reportUnreachableDatabase(databaseFailure: unknown): void
    {
        const message = "Auth could not read whether its tables are installed, because the database could not be reached. " +
            "Auth.installationStatus() answered that the database is unreachable.";
        const failureContext = {
            error: ThrownValueDescriber.messageOf(databaseFailure),
            stack: ThrownValueDescriber.stackOf(databaseFailure),
        };

        if (this.wasDatabaseUnreachable)
        {
            log().channel("Auth").debug(message, failureContext);

            return;
        }

        this.wasDatabaseUnreachable = true;
        log().channel("Auth").warn(message, failureContext);
    }

    /** Whether the app keeps sessions: the Session module is there, and `session.enabled` is on. */
    private keepsSessions(): boolean
    {
        return this.areSessionsEnabled && this.container.has(AuthInstallationInspector.SESSION_MANAGER_TOKEN);
    }

    private async findSessionTableGaps(): Promise<readonly AuthInstallationGapReport[]>
    {
        const sessionManager = await this.container.resolve(AuthInstallationInspector.SESSION_MANAGER_TOKEN);
        const sessionTable = await (await sessionManager.tableInstaller()).inspect();

        if (sessionTable.state === "installed")
        {
            return [];
        }

        return [{
            gap: AuthInstallationGap.SessionsTable,
            summary: sessionTable.state === "absent"
                ? `The session table '${sessionTable.tableName}' does not exist.`
                : `The name '${sessionTable.tableName}' reaches something that is not the session table the command ` +
                    "creates. The command says what is wrong with it.",
            command: AuthInstallationInspector.INSTALL_SESSION_TABLE_COMMAND,
        }];
    }

    /** The users table, the columns of the app's own it lacks, and the three tables of links and codes. */
    private async findAuthTableGaps(): Promise<readonly AuthInstallationGapReport[]>
    {
        const usersTable = this.configuredAuth.usersTable("Auth.installationStatus()");
        const tableInspector = await usersTable.tableInspector(this.tableNames);
        const tableStates = await tableInspector.inspect();
        const gaps: AuthInstallationGapReport[] = [];

        const usersTableState = tableStates.find((tableState) => tableState.tableKey === "users") ?? null;
        const unusableTokenTables = tableStates.filter(
            (tableState) => tableState.tableKey !== "users" && tableState.inspection.state !== "installed"
        );

        if (usersTableState !== null)
        {
            const usersTableInspection = usersTableState.inspection;

            if (usersTableInspection.state !== "installed")
            {
                gaps.push({
                    gap: AuthInstallationGap.UsersTable,
                    summary: AuthInstallationInspector.describeUnusableTable("users table", usersTableState),
                    command: AuthInstallationInspector.INSTALL_AUTH_TABLES_COMMAND,
                });
            }
            else
            {
                gaps.push(...AuthInstallationInspector.ownColumnGapsOf(
                    usersTableState.tableName,
                    tableInspector.declaredColumnsNotIn(usersTableInspection)
                ));
            }
        }

        if (unusableTokenTables.length > 0)
        {
            gaps.push({
                gap: AuthInstallationGap.TokenTables,
                summary: unusableTokenTables
                    .map((tableState) => AuthInstallationInspector.describeUnusableTable("table", tableState))
                    .join(" "),
                command: AuthInstallationInspector.INSTALL_AUTH_TABLES_COMMAND,
            });
        }

        return gaps;
    }

    /**
     * The entry for the columns of the app's own that the users table
     * lacks, or none when it has every column its declaration names.
     */
    private static ownColumnGapsOf(usersTableName: string, missingOwnColumns: readonly string[]): readonly AuthInstallationGapReport[]
    {
        if (missingOwnColumns.length === 0)
        {
            return [];
        }

        return [{
            gap: AuthInstallationGap.UsersTableColumns,
            summary: `The users table '${usersTableName}' lacks columns its declaration has: ${missingOwnColumns.join(", ")}. ` +
                "They are the app's own, which auth:install-tables does not create: add them with the app's own " +
                "install command or a migration in database/migrations/.",
            command: null,
        }];
    }

    /** One sentence on a table that is missing, or is not the table the install command creates. */
    private static describeUnusableTable(tableLabel: string, tableState: AuthTableState): string
    {
        return tableState.inspection.state === "absent"
            ? `The ${tableLabel} '${tableState.tableName}' does not exist.`
            : `The name '${tableState.tableName}' reaches something that is not the ${tableLabel} the command creates. ` +
                "The command says what is wrong with it.";
    }

    /** Whether `failure` is the database not being reached, as opposed to a statement it refused. */
    private static isConnectionFailure(failure: unknown): boolean
    {
        return failure instanceof ConnectionFailedError
            || failure instanceof ConnectionAcquireTimeoutError
            || failure instanceof ConnectionLostError;
    }
}
