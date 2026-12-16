import { describe, expect, test } from "bun:test";

import { AfterCommitHookFailureMode } from "#voltis/modules/Database/Types/AfterCommitHookFailureMode";
import { ConnectionPool } from "#voltis/modules/Database/Pool/ConnectionPool";
import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import { ConnectionSideConfigMerger } from "#voltis/modules/Database/Internal/ConnectionSideConfigMerger";
import { IsolationLevel } from "#voltis/modules/Database/Types/IsolationLevel";
import { PostgresDialect } from "#voltis/modules/Database/Sql/PostgresDialect";
import { ProgrammedConnectionFactory } from "#voltis/modules/Testing/Internal/Database/ProgrammedConnectionFactory";
import { RawSqlCompiler } from "#voltis/modules/Database/Sql/RawSqlCompiler";
import { ReadWriteRouter } from "#voltis/modules/Database/Internal/ReadWriteRouter";
import { TaggedSqlCompiler } from "#voltis/modules/Database/Sql/TaggedSqlCompiler";
import { TransactionOptionsInvalidError } from "#voltis/modules/Database/Errors/TransactionOptionsInvalidError";
import { TransactionRunner } from "#voltis/modules/Database/Transactions/TransactionRunner";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { DatabaseConnectionConfig } from "#voltis/modules/Database/Config/DatabaseConfig";
import type { ManualTransactionOptions, TransactionOptions } from "#voltis/modules/Database/Types/TransactionOptions";

// The runner narrates its lifecycle on the Database channel; the cases
// that legally RUN a transaction need a logger bound (idempotent — an
// already-bound logger is reused).
ensureTestLoggerBootstrapped();

const POOL_CONFIG_ENTRY: DatabaseConnectionConfig = {
    driver: "postgres",
    host: "validation-unit.internal",
    database: "app_db",
    username: "app_user",
};

type RunnerHarness = {
    readonly runner: TransactionRunner;
    readonly factory: ProgrammedConnectionFactory;
};

function buildRunnerHarness(): RunnerHarness
{
    const factory = new ProgrammedConnectionFactory(undefined, (fakeConnection) =>
    {
        fakeConnection.scriptDefaultResult({ rows: [{ answer: 1 }], affectedCount: 1 });
    });
    const dialect = new PostgresDialect();
    const container = createTestServiceContainer();
    const writePool = new ConnectionPool(
        "validation-unit",
        ConnectionSide.Write,
        ConnectionSideConfigMerger.resolvePoolConfig(POOL_CONFIG_ENTRY, ConnectionSide.Write),
        factory.factory,
        () => undefined
    );

    const runner = new TransactionRunner({
        connectionName: "validation-unit",
        writePool,
        readPool: null,
        router: new ReadWriteRouter("validation-unit", false, true, container),
        dialect,
        rawCompiler: new RawSqlCompiler(dialect),
        taggedCompiler: new TaggedSqlCompiler(dialect),
        container,
        defaultRetries: 0,
        configuredIdleInTransactionTimeoutMs: null,
        defaultAfterCommitHookFailureMode: AfterCommitHookFailureMode.Log,
        slowQueryThresholdMs: null,
        slowTransactionThresholdMs: null,
    });

    return { runner, factory };
}

/**
 * Runs an expected-to-fail transaction and hands back the typed error
 * so each case pins WHICH option's guard fired — validation has many
 * distinct failure paths, and a bare "it rejected" would pass for the
 * wrong one. Also proves the loud-before-any-socket contract: a
 * refused call must never have created a connection.
 */
async function captureOptionsError(
    harness: RunnerHarness,
    options: TransactionOptions
): Promise<TransactionOptionsInvalidError>
{
    try
    {
        await harness.runner.runCallbackTransaction(async () => undefined, options, null);
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(TransactionOptionsInvalidError);
        expect(harness.factory.creationCount).toBe(0);

        return thrown as TransactionOptionsInvalidError;
    }

    throw new Error("expected the option validation to throw TransactionOptionsInvalidError, but the call ran");
}

/**
 * Values every numeric option must refuse. 2^53 and 1e21 are the
 * load-bearing pair: `Number.isInteger` accepts both, so only a
 * safe-integer guard turns them away.
 */
const VALUES_OUTSIDE_THE_NUMERIC_DOMAIN: readonly number[] = [
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    2 ** 53,
    1e21,
];

describe("TransactionRunner option validation", () => {
    describe("numeric option domains — non-negative safe integers, loudly", () => {
        const NUMERIC_OPTION_NAMES = ["retries", "statementTimeoutMs", "lockTimeoutMs", "idleInTransactionTimeoutMs"] as const;

        for (const optionName of NUMERIC_OPTION_NAMES)
        {
            test(`'${optionName}' refuses every value outside its domain, naming itself`, async () => {
                for (const illegalValue of VALUES_OUTSIDE_THE_NUMERIC_DOMAIN)
                {
                    const failure = await captureOptionsError(buildRunnerHarness(), { [optionName]: illegalValue });

                    expect(failure.optionName).toBe(optionName);
                    expect(failure.message).toContain(`'${optionName}'`);
                    expect(failure.message).toContain("non-negative safe integer");
                }
            });
        }

        test("ZERO is legal for every numeric option — retry off, and Postgres's own 'timeout disabled for this transaction'", async () => {
            const harness = buildRunnerHarness();

            await harness.runner.runCallbackTransaction(async () => undefined, {
                retries: 0,
                statementTimeoutMs: 0,
                lockTimeoutMs: 0,
                idleInTransactionTimeoutMs: 0,
            }, null);

            expect(harness.factory.creationCount).toBe(1);
        });

        const TIMEOUT_OPTION_NAMES = ["statementTimeoutMs", "lockTimeoutMs", "idleInTransactionTimeoutMs"] as const;

        for (const optionName of TIMEOUT_OPTION_NAMES)
        {
            test(`'${optionName}' is bounded by the engine's 32-bit setting domain — the maximum passes, one past it is refused before any socket`, async () => {
                // Above the int32 ceiling a timeout passes a bare
                // safe-integer check and then fails at the SERVER
                // mid-recipe, costing the pooled connection — so the
                // engine's ceiling completes the honest domain here.
                const boundedHarness = buildRunnerHarness();
                await boundedHarness.runner.runCallbackTransaction(
                    async () => undefined,
                    { [optionName]: 2_147_483_647 },
                    null
                );
                expect(boundedHarness.factory.creationCount).toBe(1);

                const failure = await captureOptionsError(buildRunnerHarness(), { [optionName]: 2_147_483_648 });
                expect(failure.optionName).toBe(optionName);
                expect(failure.message).toContain("32-bit");
            });
        }

        test("'retries' stays on the plain safe-integer domain — the 32-bit setting bound is for timeouts only", async () => {
            const harness = buildRunnerHarness();

            await harness.runner.runCallbackTransaction(
                async () => undefined,
                { retries: 2_147_483_648 },
                null
            );

            expect(harness.factory.creationCount).toBe(1);
        });
    });

    describe("union and flag option domains", () => {
        test("an isolation value outside the honest set is refused naming the option and the legal values", async () => {
            const failure = await captureOptionsError(buildRunnerHarness(), { isolation: "snapshot" as never });

            expect(failure.optionName).toBe("isolation");
            expect(failure.message).toContain("IsolationLevel");
        });

        test("an afterCommitHookFailure value outside the policy pair is refused", async () => {
            const failure = await captureOptionsError(buildRunnerHarness(), { afterCommitHookFailure: "shout" as never });

            expect(failure.optionName).toBe("afterCommitHookFailure");
            expect(failure.message).toContain('"log" or "throw"');
        });

        test("non-boolean readOnly and deferrable values are refused — a truthy number must not pass as a mode", async () => {
            const readOnlyFailure = await captureOptionsError(buildRunnerHarness(), { readOnly: 1 as never });
            expect(readOnlyFailure.optionName).toBe("readOnly");

            const deferrableFailure = await captureOptionsError(buildRunnerHarness(), { deferrable: 1 as never });
            expect(deferrableFailure.optionName).toBe("deferrable");
        });
    });

    describe("the deferrable combination — the one shape Postgres gives meaning", () => {
        test.each([
            ["deferrable alone", { deferrable: true }],
            ["deferrable with serialisable but not read-only", { deferrable: true, isolation: IsolationLevel.Serializable }],
            ["deferrable with read-only but not serialisable", { deferrable: true, readOnly: true }],
            [
                "deferrable with read-only at the wrong isolation",
                { deferrable: true, readOnly: true, isolation: IsolationLevel.RepeatableRead },
            ],
        ] as const)("%s is refused rather than silently ignored", async (_shapeLabel, options) => {
            const failure = await captureOptionsError(buildRunnerHarness(), options as TransactionOptions);

            expect(failure.optionName).toBe("deferrable");
            expect(failure.message).toContain("silently ignored");
        });

        test("the legal trio — serialisable, read-only, deferrable together — runs", async () => {
            const harness = buildRunnerHarness();

            await harness.runner.runCallbackTransaction(async () => undefined, {
                isolation: IsolationLevel.Serializable,
                readOnly: true,
                deferrable: true,
            }, null);

            expect(harness.factory.creationCount).toBe(1);
        });
    });

    describe("the read-pinned mode rule", () => {
        test("a read-pinned transaction without readOnly: true is refused with the teaching message", async () => {
            const harness = buildRunnerHarness();

            let refusal: unknown = null;
            try
            {
                await harness.runner.runCallbackTransaction(async () => undefined, undefined, ConnectionSide.Read);
            }
            catch (thrown)
            {
                refusal = thrown;
            }

            expect(refusal).toBeInstanceOf(TransactionOptionsInvalidError);
            expect((refusal as TransactionOptionsInvalidError).optionName).toBe("readOnly");
            expect((refusal as TransactionOptionsInvalidError).message).toContain("read-pinned transaction requires readOnly: true");
            expect(harness.factory.creationCount).toBe(0);
        });

        test("a read-pinned transaction WITH readOnly: true runs — on a splitless entry it lands on the one pool", async () => {
            const harness = buildRunnerHarness();

            await harness.runner.runCallbackTransaction(async () => undefined, { readOnly: true }, ConnectionSide.Read);

            expect(harness.factory.creationCount).toBe(1);
        });
    });

    describe("manual-transaction options", () => {
        test("a runtime retries key on beginTransaction() is refused — a manual span has no callback to re-run", async () => {
            const harness = buildRunnerHarness();

            let refusal: unknown = null;
            try
            {
                await harness.runner.beginManualTransaction({ retries: 2 } as ManualTransactionOptions, null);
            }
            catch (thrown)
            {
                refusal = thrown;
            }

            expect(refusal).toBeInstanceOf(TransactionOptionsInvalidError);
            expect((refusal as TransactionOptionsInvalidError).optionName).toBe("retries");
            expect((refusal as TransactionOptionsInvalidError).message).toContain("beginTransaction()");
            expect(harness.factory.creationCount).toBe(0);
        });
    });
});
