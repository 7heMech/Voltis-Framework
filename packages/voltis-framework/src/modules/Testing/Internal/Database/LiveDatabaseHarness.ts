import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { PostgresDriver } from "@voltis/modules/Database/Drivers/Postgres/PostgresDriver";
import { keepLiveDatabaseState } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import type { ConnectionSideConfig, DatabaseConnectionConfig } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { DriverConnection } from "@voltis/modules/Database/Drivers/DriverConnection";
import type { DriverQueryResult } from "@voltis/modules/Database/Types/DriverQueryResult";
import type { ResolvedConnectionTarget } from "@voltis/modules/Database/Types/ResolvedConnectionTarget";

export type LiveDatabaseHarnessOptions = {
    /**
     * The one database name this harness is allowed to touch. The
     * harness resets its target wholesale, so both guards (static
     * target check and post-connect `current_database()` check) refuse
     * anything else. Defaults to the suite-owned `voltis_test`;
     * overridable so the reset machinery can one day back a userland
     * `refreshDatabase()` helper guarding that app's own test database.
     */
    readonly guardedDatabaseName?: string;
};

/**
 * The live tier's connection to the suite-owned `voltis_test`
 * database: one admin connection for catalogue queries and backend
 * control, plus the reset machinery that keeps the database
 * self-healing between runs.
 *
 * Ownership contract: `voltis_test` belongs to this suite. Every
 * `start()` PRE-CLEANS it (so a previous run's leftovers — including
 * a run kept for inspection, or a crashed run — can never fail the
 * next one), and every `stop()` cleans up again unless the keep flag
 * is set. The reset works at SCHEMA level — `voltis_test` itself is
 * never dropped. Suite tables use a `voltis_live_*` naming convention
 * so leftovers are self-describing; cleanup does not depend on it.
 *
 * Because `bun test` runs files sequentially in one process,
 * keep-mode preserves the LAST file's state — it is a single-file
 * debugging aid, not a snapshot of every file's tables.
 *
 * All server traffic goes through the module's own `PostgresDriver`,
 * so `pg` stays contained to its one adapter and the harness
 * exercises the same code path the suite exists to prove.
 */
export class LiveDatabaseHarness
{
    public static readonly DATABASE_NAME: string = "voltis_test";
    public static readonly HOST: string = "localhost";
    public static readonly PORT: number = 5432;
    public static readonly USERNAME: string = "voltis";
    public static readonly PASSWORD: string = "voltis";

    private readonly driver = new PostgresDriver();
    private readonly guardedDatabaseName: string;
    private adminConnection: DriverConnection | null = null;
    private hasStarted = false;

    public constructor(options: LiveDatabaseHarnessOptions = {})
    {
        this.guardedDatabaseName = options.guardedDatabaseName ?? LiveDatabaseHarness.DATABASE_NAME;
    }

    /**
     * Opens the admin connection, verifies both database-name guards,
     * and pre-cleans the database. Idempotent; the only method that
     * opens a socket of its own. A failure after connect closes the
     * half-established admin connection before rethrowing.
     */
    public async start(): Promise<void>
    {
        if (this.hasStarted)
        {
            return;
        }

        this.assertTargetIsGuardedDatabase();

        const adminConnection = await this.driver.connect(
            this.connectionTarget({ applicationName: "voltis-live-harness" })
        );

        try
        {
            await this.assertServerAgreesOnDatabase(adminConnection);
            this.adminConnection = adminConnection;
            await this.resetDatabase();
        }
        catch (startError)
        {
            this.adminConnection = null;
            await adminConnection.close();
            throw startError;
        }

        this.hasStarted = true;
    }

    /**
     * Cleans the database (unless the keep flag is set) and closes the
     * admin connection. A guaranteed no-op when `start()` never ran —
     * which is what lets live files call this unconditionally from
     * `afterAll` while staying inert under the closed gate.
     */
    public async stop(): Promise<void>
    {
        if (this.hasStarted === false || this.adminConnection === null)
        {
            return;
        }

        try
        {
            if (keepLiveDatabaseState() === false)
            {
                await this.resetDatabase();
            }
        }
        finally
        {
            await this.adminConnection.close();
            this.adminConnection = null;
            this.hasStarted = false;
        }
    }

    /**
     * Returns `voltis_test` to an empty, usable state. Three steps,
     * each load-bearing:
     *
     * 1. Terminate every OTHER session on the database — a crashed
     *    previous run (or a test's killed-backend victims) could hold
     *    locks that would make the schema drops hang.
     * 2. Drop every non-system schema besides `public` — search-path
     *    tests create their own schemas, and dropping tables alone
     *    would leak them.
     * 3. Drop and recreate `public` — one pair clears tables,
     *    sequences, views, types and functions. A SCHEMA drop, never a
     *    database drop: `voltis_test` itself always survives.
     */
    public async resetDatabase(): Promise<void>
    {
        const adminConnection = this.requireAdminConnection();

        await adminConnection.execute({
            text: "select pg_terminate_backend(pid) from pg_stat_activity "
                + "where datname = current_database() and pid <> pg_backend_pid()",
            parameters: [],
        });

        const schemaRows = await adminConnection.execute({
            text: "select schema_name from information_schema.schemata "
                + "where schema_name not in ('information_schema', 'public') "
                + "and schema_name not like 'pg\\_%'",
            parameters: [],
        });

        for (const schemaRow of schemaRows.rows)
        {
            const schemaName = schemaRow["schema_name"];

            if (typeof schemaName !== "string")
            {
                throw new Error(
                    "LiveDatabaseHarness.resetDatabase read a non-string schema_name from "
                    + "information_schema.schemata — refusing to continue with a corrupt catalogue read."
                );
            }

            await adminConnection.executeRaw(
                `drop schema ${LiveDatabaseHarness.quoteSchemaName(schemaName)} cascade`
            );
        }

        // `authorization pg_database_owner` restores factory ownership
        // of the recreated schema (the PostgreSQL 15+ default), so
        // later runs — and manual psql sessions — see a stock `public`.
        await adminConnection.executeRaw(
            "drop schema public cascade; create schema public authorization pg_database_owner;"
        );
    }

    /** Run one parameterised statement on the admin connection. */
    public async adminExecute(
        sqlText: string,
        parameters: readonly DatabaseValue[] = []
    ): Promise<DriverQueryResult>
    {
        return this.requireAdminConnection().execute({ text: sqlText, parameters: parameters });
    }

    /** Run raw (multi-statement capable) SQL on the admin connection. */
    public async adminExecuteRaw(sqlText: string): Promise<void>
    {
        return this.requireAdminConnection().executeRaw(sqlText);
    }

    /**
     * Open a fresh real connection through the driver — the surface
     * driver-level live cases exercise. The caller owns closing it.
     */
    public async openConnection(overrides: ConnectionSideConfig = {}): Promise<DriverConnection>
    {
        return this.driver.connect(this.connectionTarget(overrides));
    }

    /**
     * The resolved target for the suite database, with optional
     * side-config overrides — the ONE place live coordinates live.
     */
    public connectionTarget(overrides: ConnectionSideConfig = {}): ResolvedConnectionTarget
    {
        return this.driver.resolveTarget({
            connectionName: "live-harness",
            side: ConnectionSide.Write,
            configuration: { ...this.baseSideConfiguration(), ...overrides },
            fallbackApplicationName: "voltis-live-tests",
        });
    }

    /**
     * A `database.connections` entry targeting the suite database —
     * what live wiring configs and composed fixtures build from, so
     * coordinates never fork away from the harness's own.
     */
    public connectionConfigEntry(overrides: Partial<DatabaseConnectionConfig> = {}): DatabaseConnectionConfig
    {
        return {
            driver: "postgres",
            ...this.baseSideConfiguration(),
            ...overrides,
        };
    }

    /** The server-side pid of one open connection. */
    public async backendPidOf(connection: DriverConnection): Promise<number>
    {
        const result = await connection.execute({
            text: "select pg_backend_pid() as backend_pid",
            parameters: [],
        });
        const backendPid = result.rows[0]?.["backend_pid"];

        if (typeof backendPid !== "number")
        {
            throw new Error("LiveDatabaseHarness.backendPidOf read a non-numeric pg_backend_pid().");
        }

        return backendPid;
    }

    /**
     * Kill one backend server-side (via the admin connection) — the
     * inducement for death-semantics and checkout-healing cases. The
     * caller owns waiting for the client side to observe the death.
     */
    public async terminateBackend(backendPid: number): Promise<void>
    {
        await this.adminExecute("select pg_terminate_backend($1)", [backendPid]);
    }

    private baseSideConfiguration(): ConnectionSideConfig
    {
        return {
            host: LiveDatabaseHarness.HOST,
            port: LiveDatabaseHarness.PORT,
            database: LiveDatabaseHarness.DATABASE_NAME,
            username: LiveDatabaseHarness.USERNAME,
            password: LiveDatabaseHarness.PASSWORD,
        };
    }

    private requireAdminConnection(): DriverConnection
    {
        if (this.adminConnection === null)
        {
            throw new Error(
                "LiveDatabaseHarness has no admin connection — call start() before using the harness."
            );
        }

        return this.adminConnection;
    }

    /** The pre-connect guard: refuses before any socket opens. */
    private assertTargetIsGuardedDatabase(): void
    {
        const target = this.connectionTarget();

        if (target.database !== this.guardedDatabaseName)
        {
            throw new Error(
                `LiveDatabaseHarness refuses to run against database '${target.database}' — the live `
                + `suite owns '${this.guardedDatabaseName}' and resets it wholesale, so any other `
                + "target is a misconfiguration."
            );
        }
    }

    /**
     * The post-connect guard: the server's own idea of the database
     * must agree (defends against server-side aliasing or a proxy
     * remapping the target).
     */
    private async assertServerAgreesOnDatabase(connection: DriverConnection): Promise<void>
    {
        const result = await connection.execute({
            text: "select current_database() as database_name",
            parameters: [],
        });
        const reportedName = result.rows[0]?.["database_name"];

        if (reportedName !== this.guardedDatabaseName)
        {
            throw new Error(
                `LiveDatabaseHarness connected to '${String(reportedName)}' but owns only `
                + `'${this.guardedDatabaseName}' — refusing to reset a database the suite does not own.`
            );
        }
    }

    /**
     * Single-segment identifier quoting. Deliberately NOT the SQL
     * layer's `escapeIdentifier`, which splits on dots — a schema
     * literally named `a.b` must stay one segment here.
     */
    private static quoteSchemaName(schemaName: string): string
    {
        return `"${schemaName.replaceAll('"', '""')}"`;
    }
}
