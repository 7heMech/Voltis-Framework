import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { FakeDriver } from "@voltis/modules/Testing/Internal/Database/FakeDriver";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import {
    resetGlobalDatabaseManager,
    setGlobalDatabaseManager,
} from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";

export type FakeRuleDatabaseOptions = {
    /** Gives the `primary` connection a replica, so a test can see which side a check reads. */
    readonly withReadReplica?: boolean;

    /** `database.default`; `null` declares no default connection. Defaults to `"primary"`. */
    readonly defaultConnection?: string | null;
};

/** One statement a fake connection ran, with the connection and side it ran on. */
export type RecordedStatement = {
    readonly connectionName: string;
    readonly side: ConnectionSide;
    readonly connectionNumber: number;
    readonly text: string;
    readonly parameters: readonly unknown[];
};

/** A fake connection with the name and side it was opened for — never the resolved target, which carries the password. */
type OpenedConnection = {
    readonly connection: FakeDriverConnection;
    readonly connectionName: string;
    readonly side: ConnectionSide;
};

/**
 * A fake-driver `DatabaseManager` bound to the global slot, for the
 * suites that run the database validation rules: the rules reach the
 * database through `db()`, which reads that slot.
 *
 * It declares the `primary` connection (optionally with a replica) and
 * an `analytics` connection, and answers every `select exists (…)`
 * check from the values the test says the tables hold: a check whose
 * first bound value — the value being checked — is held finds a row.
 * It evaluates no other condition, so `ignore` and `where` are pinned
 * here by the statement they add, and by the live tier for what the
 * database makes of it.
 */
export class FakeRuleDatabase
{
    public static readonly CHECK_FRAGMENT: string = "select exists (";

    public readonly driver: FakeDriver;
    public readonly manager: DatabaseManager;

    private readonly heldValues: Set<unknown> = new Set();
    private readonly openedConnections: OpenedConnection[] = [];
    private checkFailure: Error | null = null;

    private constructor(options: FakeRuleDatabaseOptions)
    {
        this.driver = new FakeDriver({
            configureNewConnection: (connection, target) =>
            {
                connection.scriptDefaultResult({ rows: [], affectedCount: 0, columnNames: [] });
                connection.scriptComputedResultFor(FakeRuleDatabase.CHECK_FRAGMENT, (statement) => this.answerCheck(statement));
                this.openedConnections.push({ connection, connectionName: target.connectionName, side: target.side });
            },
        });

        const container = createTestServiceContainer();

        container.registerFrameworkRequestScopedFactory(
            DatabaseRequestState,
            () => new DatabaseRequestState(),
            "DatabaseRequestState"
        );

        this.manager = new DatabaseManager(
            FakeRuleDatabase.buildConfig(options),
            container,
            "voltis-rule-tests",
            this.driver,
            makePaginationSettings()
        );
    }

    /**
     * Builds the fake and binds its manager to the global slot. The
     * test logger is bootstrapped too: the manager logs its shutdown
     * and the router its transaction pin overrides.
     */
    public static bind(options: FakeRuleDatabaseOptions = {}): FakeRuleDatabase
    {
        ensureTestLoggerBootstrapped();

        const database = new FakeRuleDatabase(options);

        setGlobalDatabaseManager(database.manager);

        return database;
    }

    /** Shuts the manager down, idempotently, and clears the global slot. */
    public async release(): Promise<void>
    {
        await this.manager.shutdown();
        resetGlobalDatabaseManager();
    }

    /** The values the fake's tables hold: a check of one of them finds a row. */
    public holdValues(...values: readonly unknown[]): this
    {
        for (const value of values)
        {
            this.heldValues.add(value);
        }

        return this;
    }

    /** Makes every later check reject with `error`, as a failing statement would; `null` restores answers. */
    public failChecksWith(error: Error | null): this
    {
        this.checkFailure = error;

        return this;
    }

    /** Every statement run on any connection, grouped by connection in the order they opened. */
    public statements(): readonly RecordedStatement[]
    {
        return this.openedConnections.flatMap((opened, connectionIndex) =>
            opened.connection.executedStatements.map((statement) => FakeRuleDatabase.record(statement, opened, connectionIndex + 1))
        );
    }

    /** The check queries alone — every statement carrying `select exists (`. */
    public checks(): readonly RecordedStatement[]
    {
        return this.statements().filter((statement) => statement.text.includes(FakeRuleDatabase.CHECK_FRAGMENT));
    }

    private answerCheck(statement: CompiledStatement): { rows: { exists: boolean }[]; affectedCount: number; columnNames: string[] }
    {
        if (this.checkFailure !== null)
        {
            throw this.checkFailure;
        }

        return { rows: [{ exists: this.heldValues.has(statement.parameters.at(0)) }], affectedCount: 1, columnNames: ["exists"] };
    }

    private static record(statement: CompiledStatement, opened: OpenedConnection, connectionNumber: number): RecordedStatement
    {
        return {
            connectionName: opened.connectionName,
            side: opened.side,
            connectionNumber,
            text: statement.text,
            parameters: statement.parameters,
        };
    }

    private static buildConfig(options: FakeRuleDatabaseOptions): DatabaseConfigShape
    {
        return {
            default: options.defaultConnection === undefined ? "primary" : options.defaultConnection,
            bootCheck: "off",
            connections: {
                primary: {
                    driver: "postgres",
                    host: "primary.internal",
                    database: "app_db",
                    username: "app_user",
                    ...(options.withReadReplica === true ? { read: { host: "replica.internal" } } : {}),
                },
                analytics: {
                    driver: "postgres",
                    host: "analytics.internal",
                    database: "analytics_db",
                    username: "app_user",
                },
            },
        };
    }
}
