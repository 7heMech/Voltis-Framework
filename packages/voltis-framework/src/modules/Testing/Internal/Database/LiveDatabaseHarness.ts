import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import { LockNotAvailableError } from "#voltis/modules/Database/Errors/LockNotAvailableError";
import { PostgresDriver } from "#voltis/modules/Database/Drivers/Postgres/PostgresDriver";
import { keepLiveDatabaseState } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import type { ConnectionSideConfig, DatabaseConnectionConfig } from "#voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";
import type { DriverConnection } from "#voltis/modules/Database/Drivers/DriverConnection";
import type { DriverQueryResult } from "#voltis/modules/Database/Types/DriverQueryResult";
import type { ResolvedConnectionTarget } from "#voltis/modules/Database/Types/ResolvedConnectionTarget";

/** One column of a table in a live test file's schema, as `LiveDatabaseHarness.columnsOf()` reads it from the catalogue. */
export type SchemaColumn = {
    readonly name: string;

    /**
     * The column as a `create table` would declare it: its name, its type
     * as Postgres reports it, `not null`, its identity, and its default as
     * Postgres writes it back, each only when the column has it.
     */
    readonly declaration: string;
};

export type LiveDatabaseHarnessOptions = {
    /**
     * A short tag naming the live test file that builds the harness,
     * unique across every module's live tier: the test file's schema is
     * `voltis_live_<tag>`. Lowercase letters and digits, in words joined
     * by single underscores, at most
     * {@link LiveDatabaseHarness.MAX_FILE_TAG_BYTES} bytes.
     */
    readonly fileTag: string;

    /**
     * The one database name this harness is allowed to touch. Both
     * guards (static target check and post-connect `current_database()`
     * check) refuse anything else. Defaults to the suite-owned
     * `voltis_test`; overridable so the machinery can one day back a
     * userland `refreshDatabase()` helper guarding that app's own test
     * database.
     */
    readonly guardedDatabaseName?: string;
};

/**
 * One live test file's connection to the suite-owned `voltis_test`
 * database. Each live test file builds one harness with a tag of its
 * own, and its cases run in the Postgres schema that tag names,
 * `voltis_live_<tag>`: the test file's schema. The harness also holds
 * an admin connection for catalogue queries and backend control.
 *
 * - **Each test file keeps to its own schema.** Every connection the
 *   harness hands out or describes — its admin connection,
 *   `openConnection()`, `connectionTarget()` and
 *   `connectionConfigEntry()`, and through the last `withLiveManager`
 *   and the composed apps' generated configs — sets `search_path` to
 *   the test file's schema, then `public`, so the test file's
 *   unqualified DDL lands in its own schema while the extensions
 *   installed in `public` still resolve. An extra schema the test file
 *   creates for itself is named by `extraSchemaName()`, under the test
 *   file's prefix.
 * - **No test file reaches another's.** `start()` drops whatever the
 *   test file's own schemas hold (a kept or crashed earlier run) and
 *   creates its schema afresh; `stop()` drops them again unless the
 *   keep flag is set. Neither terminates a session or drops an object
 *   outside the test file's prefix, and `voltis_test` itself is never
 *   dropped.
 * - **One run of a test file at a time.** `start()` takes a
 *   session-level advisory lock keyed by the test file's schema on its
 *   admin connection, and refuses to start, naming the session that
 *   holds it, while another run of the same test file holds it: two
 *   runs of one test file share its schema, so each would drop the
 *   other's tables mid-run, and a table installed while the schema was
 *   gone would land in `public`. The lock goes with the admin
 *   connection, so `stop()`, and a run that crashed, both release it. A
 *   different test file is never refused, unless the hashes of the two
 *   schema names collide, which is all but impossible.
 * - **A drop never hangs.** A drop waits at most
 *   {@link LiveDatabaseHarness.DROP_LOCK_TIMEOUT_MS} for any one lock
 *   on an object in the test file's schemas — long enough for the
 *   backend of a client the case terminated to leave — and then fails,
 *   naming the sessions still holding them, so a case that leaked an
 *   open transaction is named rather than waited on.
 *
 * Why the isolation: Bun runs the test files one after another in one
 * process, but a hook or test that passes Bun's timeout (5s unless the
 * test file sets its own) is abandoned by the runner while its async
 * code runs on into the next test file. So a slow `afterAll` — a
 * teardown waiting on a lock or a drain — can reach `stop()` while the
 * next test file is running. A `stop()` that swept the whole database
 * would end that test file's sessions, its admin connection among
 * them; one that keeps to its own test file's schemas does no harm
 * beyond them.
 *
 * Under the keep flag every test file's schema survives its run, ready
 * for inspection; the next run's `start()` clears what the earlier run
 * of the same test file left before using the schema. All server
 * traffic goes through the module's own `PostgresDriver`, so `pg`
 * stays contained to its one adapter and the harness exercises the
 * code path the suite exists to prove.
 */
export class LiveDatabaseHarness
{
    public static readonly DATABASE_NAME: string = "voltis_test";
    public static readonly HOST: string = "localhost";
    public static readonly PORT: number = 5432;
    public static readonly USERNAME: string = "voltis";
    public static readonly PASSWORD: string = "voltis";

    /** Every live test file's schema starts with this, then the test file's tag. */
    public static readonly SCHEMA_PREFIX: string = "voltis_live_";

    /** Joins a test file's schema name to the suffix of an extra schema of its own. */
    public static readonly EXTRA_SCHEMA_SEPARATOR: string = "__";

    /** Room for the tag inside a 63-byte identifier, with an extra schema's suffix after it. */
    public static readonly MAX_FILE_TAG_BYTES: number = 24;

    /**
     * The longest identifier or `application_name` Postgres keeps, in
     * bytes: it truncates longer ones without a word, which would make
     * an exact-match count of a long name vacuously zero.
     */
    public static readonly MAX_NAME_BYTES: number = 63;

    /** How long one schema drop waits for any one lock on an object in the schema. */
    public static readonly DROP_LOCK_TIMEOUT_MS: number = 3_000;

    private static readonly FILE_TAG_SHAPE: RegExp = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;

    /**
     * The first key of the advisory lock a run of a live test file holds, the
     * second being its schema name, both hashed: a key of its own, so the
     * lock never meets an advisory lock a case takes.
     */
    private static readonly RUN_LOCK_NAMESPACE: string = "voltis-live-harness-run";

    /** How `columnsOf()` writes a column's identity, by the letter the catalogue's `attidentity` holds for it. */
    private static readonly IDENTITY_CLAUSES: ReadonlyMap<string, string> = new Map([
        ["a", " generated always as identity"],
        ["d", " generated by default as identity"],
    ]);

    /** The test file's tag, as given. */
    public readonly fileTag: string;

    /** The test file's own schema, first in every connection's `search_path`. */
    public readonly schemaName: string;

    /**
     * The application name a connection that names none takes: one of
     * the test file's own, so a server-side count can tell the test
     * files apart.
     */
    public readonly fallbackApplicationName: string;

    private readonly driver = new PostgresDriver();
    private readonly guardedDatabaseName: string;
    private adminConnection: DriverConnection | null = null;
    private hasStarted = false;

    public constructor(options: LiveDatabaseHarnessOptions)
    {
        LiveDatabaseHarness.requireValidFileTag(options.fileTag);

        this.fileTag = options.fileTag;
        this.schemaName = `${LiveDatabaseHarness.SCHEMA_PREFIX}${options.fileTag}`;
        this.fallbackApplicationName = `voltis-live-${options.fileTag}`;
        this.guardedDatabaseName = options.guardedDatabaseName ?? LiveDatabaseHarness.DATABASE_NAME;
    }

    /**
     * Opens the admin connection, verifies both database-name guards,
     * claims the test file's run, and gives the test file a fresh
     * schema, dropping whatever an earlier run left in the test file's
     * schemas. Idempotent; the only method that opens a socket of its
     * own. A failure after connect, a run of the same test file already
     * running included, closes the half-established admin connection
     * before rethrowing.
     */
    public async start(): Promise<void>
    {
        if (this.hasStarted)
        {
            return;
        }

        this.assertTargetIsGuardedDatabase();

        const adminConnection = await this.driver.connect(
            this.connectionTarget({ applicationName: `voltis-live-harness-${this.fileTag}` })
        );

        try
        {
            await this.assertServerAgreesOnDatabase(adminConnection);
            await this.claimRunOfTestFile(adminConnection);
            this.adminConnection = adminConnection;
            await this.resetOwnSchemas();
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
     * Drops the test file's schemas (unless the keep flag is set) and
     * closes the admin connection, which releases the test file's run for
     * the next. A guaranteed no-op when `start()` never ran — which is
     * what lets live test files call this unconditionally from `afterAll`
     * while staying inert under the closed gate.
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
                await this.dropOwnSchemas();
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
     * Returns the test file to an empty schema of its own: every schema
     * under the test file's prefix is dropped — its own and its extra
     * ones, with everything in them — and its own is created afresh.
     * Nothing outside the prefix is touched.
     */
    public async resetOwnSchemas(): Promise<void>
    {
        await this.dropOwnSchemas();
        await this.requireAdminConnection().executeRaw(`create schema ${LiveDatabaseHarness.quoteSchemaName(this.schemaName)}`);
    }

    /**
     * The name of an extra schema the test file creates for itself — a
     * tenant schema, a search-path case — kept under the test file's
     * prefix so the harness drops it with the test file's own schema.
     * The caller creates it.
     */
    public extraSchemaName(suffix: string): string
    {
        if (suffix.length === 0)
        {
            throw new Error("LiveDatabaseHarness.extraSchemaName needs a suffix to tell the schema apart from the test file's own.");
        }

        const extraSchemaName = `${this.schemaName}${LiveDatabaseHarness.EXTRA_SCHEMA_SEPARATOR}${suffix}`;

        LiveDatabaseHarness.refuseOverlongName("schema name", extraSchemaName);

        return extraSchemaName;
    }

    /**
     * The table `tableName` in the test file's own schema, or in
     * `schemaName` (one of its extra schemas), written as a statement
     * names it: the schema's name and the table's, each in double quotes
     * with any double quote inside it doubled, so a name that needs
     * quoting stays one name. For a hand-written statement on the admin
     * connection, which reaches a table whatever its search path.
     */
    public qualifiedName(tableName: string, schemaName: string = this.schemaName): string
    {
        return `${LiveDatabaseHarness.quoteSchemaName(schemaName)}.${LiveDatabaseHarness.quoteSchemaName(tableName)}`;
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
     * Every table in the test file's own schema, by name, in
     * alphabetical order, as the catalogue holds them: ordinary and
     * partitioned tables, and views and materialized views too, since a
     * view named as a table would stand where that table is looked for.
     */
    public async tablesInOwnSchema(): Promise<readonly string[]>
    {
        const result = await this.adminExecute(
            "select relation.relname::text as name from pg_class as relation "
            + "join pg_namespace as namespace on namespace.oid = relation.relnamespace "
            + "where namespace.nspname = $1 and relation.relkind in ('r', 'p', 'v', 'm') order by relation.relname",
            [this.schemaName]
        );

        return result.rows.map((row) => String(row["name"]));
    }

    /**
     * Each column of `tableName` in the test file's own schema, in the
     * table's order, as the catalogue holds it. None for a table the
     * schema does not hold.
     */
    public async columnsOf(tableName: string): Promise<readonly SchemaColumn[]>
    {
        const result = await this.adminExecute(
            "select column_row.attname::text as name, format_type(column_row.atttypid, column_row.atttypmod) as type, "
            + "column_row.attnotnull as is_not_null, column_row.attidentity::text as identity, "
            + "pg_get_expr(column_default.adbin, column_default.adrelid) as default_expression "
            + "from pg_attribute as column_row "
            + "left join pg_attrdef as column_default on column_default.adrelid = column_row.attrelid and column_default.adnum = column_row.attnum "
            + "where column_row.attrelid = to_regclass($1) and column_row.attnum > 0 and not column_row.attisdropped "
            + "order by column_row.attnum",
            [this.qualifiedName(tableName)]
        );

        return result.rows.map((row) =>
        {
            const name = String(row["name"]);
            const notNull = row["is_not_null"] === true ? " not null" : "";
            const identity = LiveDatabaseHarness.IDENTITY_CLAUSES.get(String(row["identity"])) ?? "";
            const defaultExpression = row["default_expression"] === null ? "" : ` default ${String(row["default_expression"])}`;

            return { name: name, declaration: `${name} ${String(row["type"])}${notNull}${identity}${defaultExpression}` };
        });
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
     * `searchPath: null` opts a connection out of the test file's schema.
     */
    public connectionTarget(overrides: ConnectionSideConfig = {}): ResolvedConnectionTarget
    {
        LiveDatabaseHarness.refuseOverlongApplicationName(overrides);

        return this.driver.resolveTarget({
            connectionName: "live-harness",
            side: ConnectionSide.Write,
            configuration: { ...this.baseSideConfiguration(), ...overrides },
            fallbackApplicationName: this.fallbackApplicationName,
        });
    }

    /**
     * A `database.connections` entry targeting the suite database —
     * what live wiring configs and composed fixtures build from, so
     * coordinates never fork away from the harness's own.
     */
    public connectionConfigEntry(overrides: Partial<DatabaseConnectionConfig> = {}): DatabaseConnectionConfig
    {
        LiveDatabaseHarness.refuseOverlongApplicationName(overrides);
        LiveDatabaseHarness.refuseOverlongApplicationName(overrides.read ?? {});
        LiveDatabaseHarness.refuseOverlongApplicationName(overrides.write ?? {});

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
     * Terminate one backend server-side (via the admin connection) —
     * the inducement for death-semantics and checkout-healing cases.
     * The caller owns waiting for the client side to observe the death.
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
            searchPath: [this.schemaName, "public"],
        };
    }

    /** Drops every schema under the test file's prefix, each within the lock timeout. */
    private async dropOwnSchemas(): Promise<void>
    {
        for (const ownedSchemaName of await this.ownedSchemaNames())
        {
            await this.dropSchemaWithinLockTimeout(ownedSchemaName);
        }
    }

    /** The test file's own schema and its extra ones, as the catalogue lists them now. */
    private async ownedSchemaNames(): Promise<readonly string[]>
    {
        const extraSchemaPattern = `${this.schemaName}${LiveDatabaseHarness.EXTRA_SCHEMA_SEPARATOR}`
            .replaceAll("\\", "\\\\")
            .replaceAll("_", "\\_")
            .replaceAll("%", "\\%");
        const result = await this.requireAdminConnection().execute({
            text: "select nspname from pg_namespace where nspname = $1 or nspname like $2 escape '\\' order by nspname",
            parameters: [this.schemaName, `${extraSchemaPattern}%`],
        });

        return result.rows.map((schemaRow) =>
        {
            const schemaName = schemaRow["nspname"];

            if (typeof schemaName !== "string")
            {
                throw new Error(
                    "LiveDatabaseHarness read a non-string nspname from pg_namespace — refusing to continue with a corrupt catalogue read."
                );
            }

            return schemaName;
        });
    }

    /**
     * Drops one schema with everything in it, waiting at most the lock
     * timeout for any one lock on its objects. The timeout and the drop
     * share one implicit transaction, so a failed drop leaves the admin
     * connection's own setting as it was.
     */
    private async dropSchemaWithinLockTimeout(schemaName: string): Promise<void>
    {
        try
        {
            await this.requireAdminConnection().executeRaw(
                `set lock_timeout = '${LiveDatabaseHarness.DROP_LOCK_TIMEOUT_MS}ms'; `
                + `drop schema ${LiveDatabaseHarness.quoteSchemaName(schemaName)} cascade; `
                + "reset lock_timeout"
            );
        }
        catch (dropError)
        {
            if (dropError instanceof LockNotAvailableError)
            {
                throw new Error(
                    `LiveDatabaseHarness could not drop schema '${schemaName}' within its `
                    + `${LiveDatabaseHarness.DROP_LOCK_TIMEOUT_MS}ms lock timeout: ${await this.describeLockHolders(schemaName)}`,
                    { cause: dropError }
                );
            }

            throw dropError;
        }
    }

    /**
     * Names the sessions holding a lock on the schema or on a relation
     * in it — the leak a blocked drop points at. Read from `pg_locks`
     * once the drop has failed: its wait is over by then, so there is
     * no waiter left for `pg_blocking_pids()` to ask about.
     */
    private async describeLockHolders(schemaName: string): Promise<string>
    {
        const result = await this.requireAdminConnection().execute({
            text: "select distinct activity.pid, activity.application_name, activity.state "
                + "from pg_locks held "
                + "join pg_stat_activity activity on activity.pid = held.pid "
                + "left join pg_class relation on held.locktype = 'relation' and relation.oid = held.relation "
                + "left join pg_namespace relation_schema on relation_schema.oid = relation.relnamespace "
                + "where held.granted and held.pid <> pg_backend_pid() "
                + "and (relation_schema.nspname = $1 "
                + "or (held.locktype = 'object' and held.classid = 'pg_namespace'::regclass and held.objid = to_regnamespace($1)::oid)) "
                + "order by activity.pid",
            parameters: [schemaName],
        });

        if (result.rows.length === 0)
        {
            return "the sessions holding its locks had left by the time they were read.";
        }

        const holders = result.rows.map((holderRow) =>
            `pid ${String(holderRow["pid"])} ('${String(holderRow["application_name"])}', ${String(holderRow["state"])})`
        );

        return `held by ${holders.join(", ")} — a case left a transaction open on an object in this test file's schemas.`;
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

    /**
     * Takes the test file's run lock on `connection`, or refuses, naming
     * the session that holds it: another run of the same test file,
     * which shares its schema.
     */
    private async claimRunOfTestFile(connection: DriverConnection): Promise<void>
    {
        const claim = await connection.execute({
            text: "select pg_try_advisory_lock(hashtext($1), hashtext($2)) as claimed",
            parameters: [LiveDatabaseHarness.RUN_LOCK_NAMESPACE, this.schemaName],
        });

        if (claim.rows[0]?.["claimed"] === true)
        {
            return;
        }

        throw new Error(
            `LiveDatabaseHarness cannot start the live test file tagged '${this.fileTag}': another run of the same test file is `
            + `already running against '${this.guardedDatabaseName}' (${await this.describeRunHolder(connection)}). `
            + `Two runs of one test file share its schema, '${this.schemaName}', so each would drop and recreate the `
            + "other's tables while it ran. Wait for the other run to finish, or stop it, then run this test file again."
        );
    }

    /** The session holding the test file's run lock, for the refusal; read once the claim has failed. */
    private async describeRunHolder(connection: DriverConnection): Promise<string>
    {
        const result = await connection.execute({
            text: "select activity.pid, activity.application_name, activity.backend_start::text as started_at "
                + "from pg_locks held "
                + "join pg_stat_activity activity on activity.pid = held.pid "
                + "where held.locktype = 'advisory' and held.granted and held.objsubid = 2 "
                + "and held.classid = hashtext($1)::oid and held.objid = hashtext($2)::oid",
            parameters: [LiveDatabaseHarness.RUN_LOCK_NAMESPACE, this.schemaName],
        });
        const holder = result.rows[0];

        if (holder === undefined)
        {
            return "its session had left by the time it was read";
        }

        return `held by session pid ${String(holder["pid"])}, application '${String(holder["application_name"])}', `
            + `connected since ${String(holder["started_at"])}`;
    }

    /** The pre-connect guard: refuses before any socket opens. */
    private assertTargetIsGuardedDatabase(): void
    {
        const target = this.connectionTarget();

        if (target.database !== this.guardedDatabaseName)
        {
            throw new Error(
                `LiveDatabaseHarness refuses to run against database '${target.database}' — the live `
                + `suite owns '${this.guardedDatabaseName}', so any other target is a misconfiguration.`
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
                + `'${this.guardedDatabaseName}' — refusing to touch a database the suite does not own.`
            );
        }
    }

    private static requireValidFileTag(fileTag: string): void
    {
        if (LiveDatabaseHarness.FILE_TAG_SHAPE.test(fileTag) === false)
        {
            throw new Error(
                `LiveDatabaseHarness file tag '${fileTag}' is not lowercase letters and digits in words joined by single `
                + "underscores; a double underscore is what separates a test file's extra schemas from its own."
            );
        }

        if (Buffer.byteLength(fileTag, "utf8") > LiveDatabaseHarness.MAX_FILE_TAG_BYTES)
        {
            throw new Error(
                `LiveDatabaseHarness file tag '${fileTag}' is longer than ${LiveDatabaseHarness.MAX_FILE_TAG_BYTES} bytes, `
                + "which leaves no room for an extra schema's suffix inside a 63-byte schema name."
            );
        }
    }

    /** Refuses an `application_name` Postgres would truncate. */
    private static refuseOverlongApplicationName(sideConfiguration: ConnectionSideConfig): void
    {
        if (typeof sideConfiguration.applicationName === "string")
        {
            LiveDatabaseHarness.refuseOverlongName("application_name", sideConfiguration.applicationName);
        }
    }

    private static refuseOverlongName(kind: string, name: string): void
    {
        const nameBytes = Buffer.byteLength(name, "utf8");

        if (nameBytes > LiveDatabaseHarness.MAX_NAME_BYTES)
        {
            throw new Error(
                `LiveDatabaseHarness refuses the ${kind} '${name}': it is ${nameBytes} bytes, and Postgres keeps only `
                + `${LiveDatabaseHarness.MAX_NAME_BYTES}, truncating the rest without a word.`
            );
        }
    }

    /**
     * Single-segment identifier quoting, for a schema's name and a
     * table's. Deliberately NOT the SQL layer's `escapeIdentifier`, which
     * splits on dots — a schema literally named `a.b` must stay one
     * segment here.
     */
    private static quoteSchemaName(schemaName: string): string
    {
        return `"${schemaName.replaceAll('"', '""')}"`;
    }
}
