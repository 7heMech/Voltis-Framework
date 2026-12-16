import { FakeDatabase } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";
import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { DatabaseManager } from "#voltis/modules/Database/DatabaseManager";
import type { FakeDriver } from "#voltis/modules/Testing/Internal/Database/FakeDriver";
import type { RecordedStatement } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";
import type { ScriptableQueryResult } from "#voltis/modules/Testing/Internal/Database/FakeDriverConnection";

export type FakeRuleDatabaseOptions = {
    /** Gives the `primary` connection a replica, so a test can see which side a check reads. */
    readonly withReadReplica?: boolean;

    /** `database.default`; `null` declares no default connection. Defaults to `"primary"`. */
    readonly defaultConnection?: string | null;
};

/**
 * The validation rules' layer over `FakeDatabase`: a fake-driver
 * manager bound to the global slot, since the rules reach the database
 * through `db()`, which reads that slot.
 *
 * It declares the `primary` connection (optionally with a replica) and
 * an `analytics` connection, and answers every `select exists (…)`
 * check from the values the test says the tables hold: a check whose
 * first bound value — the value being checked — is held finds a row.
 * It evaluates no other condition, so `ignore` and `where` are pinned
 * here by the statement they add, and by the live tier for what the
 * database makes of it. Every other statement answers no rows.
 */
export class FakeRuleDatabase
{
    public static readonly CHECK_FRAGMENT: string = "select exists (";

    public readonly driver: FakeDriver;
    public readonly manager: DatabaseManager;

    private readonly database: FakeDatabase;
    private readonly heldValues: Set<unknown> = new Set();
    private checkFailure: Error | null = null;

    private constructor(options: FakeRuleDatabaseOptions)
    {
        this.database = FakeDatabase.bind({
            ...(options.withReadReplica === undefined ? {} : { withReadReplica: options.withReadReplica }),
            ...(options.defaultConnection === undefined ? {} : { defaultConnection: options.defaultConnection }),
            extraConnections: {
                analytics: {
                    driver: "postgres",
                    host: "analytics.internal",
                    database: "analytics_db",
                    username: "app_user",
                },
            },
            fallbackApplicationName: "voltis-rule-tests",
            defaultResult: { rows: [], affectedCount: 0, columnNames: [] },
        });
        this.database.answerUnmatchedStatementsWith((statement) => this.answerCheck(statement));
        this.driver = this.database.driver;
        this.manager = this.database.manager;
    }

    /**
     * Builds the fake and binds its manager to the global slot. The
     * test logger is bootstrapped too: the manager logs its shutdown
     * and the router its transaction pin overrides.
     */
    public static bind(options: FakeRuleDatabaseOptions = {}): FakeRuleDatabase
    {
        return new FakeRuleDatabase(options);
    }

    /** Shuts the manager down, idempotently, and clears the global slot. */
    public async release(): Promise<void>
    {
        await this.database.release();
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
        return this.database.statements();
    }

    /** The check queries alone — every statement carrying `select exists (`. */
    public checks(): readonly RecordedStatement[]
    {
        return this.statements().filter((statement) => statement.text.includes(FakeRuleDatabase.CHECK_FRAGMENT));
    }

    /**
     * A check's answer from the held values; any other statement is
     * left to the default, no rows.
     */
    private answerCheck(statement: CompiledStatement): ScriptableQueryResult | null
    {
        if (statement.text.includes(FakeRuleDatabase.CHECK_FRAGMENT) === false)
        {
            return null;
        }

        if (this.checkFailure !== null)
        {
            throw this.checkFailure;
        }

        return { rows: [{ exists: this.heldValues.has(statement.parameters.at(0)) }], affectedCount: 1, columnNames: ["exists"] };
    }
}
