import { afterEach, describe, expect, test } from "bun:test";

import { AfterCommitHookFailureMode } from "@voltis/modules/Database/Types/AfterCommitHookFailureMode";
import { ConnectionPool } from "@voltis/modules/Database/Pool/ConnectionPool";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import { ConnectionSideConfigMerger } from "@voltis/modules/Database/Internal/ConnectionSideConfigMerger";
import { DeadlockDetectedError } from "@voltis/modules/Database/Errors/DeadlockDetectedError";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { ProgrammedConnectionFactory } from "@voltis/modules/Testing/Internal/Database/ProgrammedConnectionFactory";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { RawSqlCompiler } from "@voltis/modules/Database/Sql/RawSqlCompiler";
import { ReadWriteRouter } from "@voltis/modules/Database/Internal/ReadWriteRouter";
import { SerializationFailureError } from "@voltis/modules/Database/Errors/SerializationFailureError";
import { TaggedSqlCompiler } from "@voltis/modules/Database/Sql/TaggedSqlCompiler";
import { TransactionAbortedError } from "@voltis/modules/Database/Errors/TransactionAbortedError";
import { TransactionOptionsInvalidError } from "@voltis/modules/Database/Errors/TransactionOptionsInvalidError";
import { TransactionRunner } from "@voltis/modules/Database/Transactions/TransactionRunner";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import {
    CapturingTransport,
    ensureTestLoggerBootstrapped,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { DatabaseConnectionConfig } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";

ensureTestLoggerBootstrapped();

const POOL_CONFIG_ENTRY: DatabaseConnectionConfig = {
    driver: "postgres",
    host: "retry-integration.internal",
    database: "app_db",
    username: "app_user",
};

type RetryHarness = {
    readonly runner: TransactionRunner;
    readonly recordedBackoffDelays: number[];
    readonly builtConnections: readonly FakeDriverConnection[];
    allTexts(): readonly string[];
};

/**
 * The runner wired directly (rather than through `DatabaseManager`)
 * because the backoff seam — `sleepFn` — is a constructor-only test
 * hook: recorded delays instead of real timer waits.
 */
function buildRetryHarness(options: { readonly defaultRetries?: number } = {}): RetryHarness
{
    const recordedBackoffDelays: number[] = [];
    const factory = new ProgrammedConnectionFactory(undefined, (fakeConnection) =>
    {
        fakeConnection.scriptDefaultResult({ rows: [{ answer: 1 }], affectedCount: 1 });
    });
    const dialect = new PostgresDialect();
    const container = createTestServiceContainer();
    const writePool = new ConnectionPool(
        "retry-integration",
        ConnectionSide.Write,
        ConnectionSideConfigMerger.resolvePoolConfig(POOL_CONFIG_ENTRY, ConnectionSide.Write),
        factory.factory,
        () => undefined
    );

    const runner = new TransactionRunner({
        connectionName: "retry-integration",
        writePool,
        readPool: null,
        router: new ReadWriteRouter("retry-integration", false, true, container),
        dialect,
        rawCompiler: new RawSqlCompiler(dialect),
        taggedCompiler: new TaggedSqlCompiler(dialect),
        container,
        defaultRetries: options.defaultRetries ?? 0,
        configuredIdleInTransactionTimeoutMs: null,
        defaultAfterCommitHookFailureMode: AfterCommitHookFailureMode.Log,
        slowQueryThresholdMs: null,
        slowTransactionThresholdMs: null,
        sleepFn: async (delayMs: number): Promise<void> =>
        {
            recordedBackoffDelays.push(delayMs);
        },
    });

    return {
        runner,
        recordedBackoffDelays,
        builtConnections: factory.builtConnections,
        allTexts: (): readonly string[] =>
            factory.builtConnections.flatMap(
                (fakeConnection) => fakeConnection.executedStatements.map((statement) => statement.text)
            ),
    };
}

function deadlock(attemptNumber: number): DeadlockDetectedError
{
    return new DeadlockDetectedError(
        `deadlock detected on attempt ${attemptNumber}`,
        { sqlState: "40P01", sql: "update contended", parameterCount: 0 }
    );
}

let restoreLogger: (() => void) | null = null;

function captureLogs(): CapturingTransport
{
    const installed = installCapturingLogger();
    restoreLogger = installed.restore;

    return installed.transport;
}

afterEach(() =>
{
    restoreLogger?.();
    restoreLogger = null;
});

describe("the class-40 retry loop", () => {
    // Recovery cases throw the typed error from the CALLBACK: the
    // runner dispatches on instanceof and cannot tell driver-origin
    // from callback-origin, while a scripted driver failure would fire
    // on EVERY attempt (the pool re-serves the same fake connection),
    // which is the exhaustion shape rather than the recovery one.
    test("a class-40 first attempt re-runs the WHOLE callback as a fresh attempt, and the second attempt's value returns", async () => {
        const harness = buildRetryHarness();
        let attemptCount = 0;

        const returnedValue = await harness.runner.runCallbackTransaction(async (transaction) =>
        {
            attemptCount += 1;

            if (attemptCount === 1)
            {
                throw deadlock(1);
            }

            await transaction.insert("insert on the surviving attempt");

            return "recovered";
        }, { retries: 3 }, null);

        expect(returnedValue).toBe("recovered");
        expect(attemptCount).toBe(2);
        expect(harness.recordedBackoffDelays).toHaveLength(1);

        // A fresh attempt means a fresh BEGIN — the failed attempt
        // rolled back, and the survivor carries the work.
        expect(harness.allTexts()).toEqual([
            "begin",
            "rollback",
            "begin",
            "insert on the surviving attempt",
            "commit",
        ]);
    });

    test("backoff is full-jitter exponential — every recorded delay sits inside random(0, min(cap, base × 2^(attempt − 1)))", async () => {
        const harness = buildRetryHarness();
        let attemptCount = 0;

        await harness.runner.runCallbackTransaction(async () =>
        {
            attemptCount += 1;

            if (attemptCount <= 3)
            {
                throw new SerializationFailureError(
                    "could not serialize access",
                    { sqlState: "40001", sql: "update contended", parameterCount: 0 }
                );
            }
        }, { retries: 3 }, null);

        expect(harness.recordedBackoffDelays).toHaveLength(3);

        const perAttemptCeilings = [
            TransactionRunner.RETRY_BASE_DELAY_MS,
            TransactionRunner.RETRY_BASE_DELAY_MS * 2,
            TransactionRunner.RETRY_BASE_DELAY_MS * 4,
        ].map((exponentialCeiling) => Math.min(TransactionRunner.RETRY_MAX_DELAY_MS, exponentialCeiling));

        harness.recordedBackoffDelays.forEach((recordedDelay, backoffIndex) =>
        {
            expect(recordedDelay).toBeGreaterThanOrEqual(0);
            expect(recordedDelay).toBeLessThanOrEqual(perAttemptCeilings[backoffIndex] ?? 0);
        });
    });

    test("exhaustion rethrows the FINAL class-40 error unchanged and warns once with the attempt count", async () => {
        const capturedLogs = captureLogs();
        const harness = buildRetryHarness();
        let attemptCount = 0;

        let observedFailure: unknown = null;
        try
        {
            await harness.runner.runCallbackTransaction(async () =>
            {
                attemptCount += 1;
                throw deadlock(attemptCount);
            }, { retries: 2 }, null);
        }
        catch (thrown)
        {
            observedFailure = thrown;
        }
        await log().flush();

        // No wrapper class: instanceof works identically with retry on
        // or off, and the error is the LAST attempt's, unchanged.
        expect(observedFailure).toBeInstanceOf(DeadlockDetectedError);
        expect((observedFailure as DeadlockDetectedError).message).toContain("attempt 3");
        expect(attemptCount).toBe(3);

        const exhaustionWarnings = capturedLogs.records().filter(
            (record) => record.levelName === "WARN" && record.message.includes("exhausted its retries")
        );
        expect(exhaustionWarnings).toHaveLength(1);
        expect(exhaustionWarnings[0]?.context["attempts"]).toBe(3);
    });

    test("with retries off, a DRIVER-origin class-40 propagates typed on the first attempt — the translator's identity survives the runner", async () => {
        const harness = buildRetryHarness();
        const driverOriginDeadlock = deadlock(1);

        // Pre-create the connection so the failure can be scripted on it.
        await harness.runner.runCallbackTransaction(async () => undefined, undefined, null);
        harness.builtConnections[0]?.scriptFailureFor("update contended", driverOriginDeadlock);

        let observedFailure: unknown = null;
        try
        {
            await harness.runner.runCallbackTransaction(async (transaction) =>
            {
                await transaction.update("update contended");
            }, undefined, null);
        }
        catch (thrown)
        {
            observedFailure = thrown;
        }

        expect(observedFailure).toBe(driverOriginDeadlock);
        expect(harness.recordedBackoffDelays).toHaveLength(0);
    });

    test("a non-class-40 failure never retries, however many retries are armed", async () => {
        const harness = buildRetryHarness();
        let attemptCount = 0;

        let observedFailure: unknown = null;
        try
        {
            await harness.runner.runCallbackTransaction(async () =>
            {
                attemptCount += 1;
                throw new Error("an ordinary business failure");
            }, { retries: 5 }, null);
        }
        catch (thrown)
        {
            observedFailure = thrown;
        }

        expect((observedFailure as Error).message).toBe("an ordinary business failure");
        expect(attemptCount).toBe(1);
        expect(harness.recordedBackoffDelays).toHaveLength(0);
    });

    test("a retry abandoned by a DIFFERENT failure propagates the new failure and warns naming what it was retrying", async () => {
        const capturedLogs = captureLogs();
        const harness = buildRetryHarness();
        let attemptCount = 0;
        const secondAttemptFailure = new Error("the pool closed mid-retry");

        let observedFailure: unknown = null;
        try
        {
            await harness.runner.runCallbackTransaction(async () =>
            {
                attemptCount += 1;

                if (attemptCount === 1)
                {
                    throw deadlock(1);
                }

                throw secondAttemptFailure;
            }, { retries: 3 }, null);
        }
        catch (thrown)
        {
            observedFailure = thrown;
        }
        await log().flush();

        expect(observedFailure).toBe(secondAttemptFailure);

        const abandonmentWarnings = capturedLogs.records().filter(
            (record) => record.levelName === "WARN" && record.message.includes("abandoned")
        );
        expect(abandonmentWarnings).toHaveLength(1);
        expect(abandonmentWarnings[0]?.context["abandonedRetryOf"]).toBe("DeadlockDetectedError");
    });

    describe("retry policy belongs to the transaction owner", () => {
        test("defaultRetries arms the OUTERMOST scope with no per-call option at all", async () => {
            const harness = buildRetryHarness({ defaultRetries: 2 });
            let attemptCount = 0;

            await harness.runner.runCallbackTransaction(async () =>
            {
                attemptCount += 1;

                if (attemptCount === 1)
                {
                    throw deadlock(1);
                }
            }, undefined, null);

            expect(attemptCount).toBe(2);
        });

        test("a nested transaction() under an armed defaultRetries composes silently — the config default can never trip the nested rule", async () => {
            const harness = buildRetryHarness({ defaultRetries: 3 });

            await harness.runner.runCallbackTransaction(async () =>
            {
                await harness.runner.runCallbackTransaction(async () => undefined, undefined, null);
            }, undefined, null);

            expect(harness.allTexts()).toEqual([
                "begin",
                'savepoint "voltis_savepoint_1"',
                'release savepoint "voltis_savepoint_1"',
                "commit",
            ]);
        });

        test("an EXPLICIT retries on a nested scope — zero included — throws the teaching error naming the outermost rule and savepoint()", async () => {
            const harness = buildRetryHarness();

            let observedFailure: unknown = null;
            try
            {
                await harness.runner.runCallbackTransaction(async () =>
                {
                    await harness.runner.runCallbackTransaction(async () => undefined, { retries: 0 }, null);
                }, undefined, null);
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(TransactionOptionsInvalidError);
            expect((observedFailure as TransactionOptionsInvalidError).optionName).toBe("retries");
            expect((observedFailure as TransactionOptionsInvalidError).message).toContain("outermost transaction");
            expect((observedFailure as TransactionOptionsInvalidError).message).toContain("trx.savepoint(");
        });
    });

    describe("hooks across attempts", () => {
        test("a failed attempt's hook queue is discarded with its rollback — only the surviving attempt's afterCommit runs, once", async () => {
            const harness = buildRetryHarness();
            let attemptCount = 0;
            let afterCommitRunCount = 0;

            await harness.runner.runCallbackTransaction(async (transaction) =>
            {
                attemptCount += 1;
                transaction.afterCommit(() =>
                {
                    afterCommitRunCount += 1;
                });

                if (attemptCount === 1)
                {
                    throw deadlock(1);
                }
            }, { retries: 2 }, null);

            expect(attemptCount).toBe(2);
            expect(afterCommitRunCount).toBe(1);
        });

        test("afterRollback fires for the FINAL failed attempt only — retried attempts discard theirs", async () => {
            const harness = buildRetryHarness();
            let attemptCount = 0;
            let afterRollbackRunCount = 0;

            let observedFailure: unknown = null;
            try
            {
                await harness.runner.runCallbackTransaction(async (transaction) =>
                {
                    attemptCount += 1;
                    transaction.afterRollback(() =>
                    {
                        afterRollbackRunCount += 1;
                    });
                    throw deadlock(attemptCount);
                }, { retries: 1 }, null);
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(DeadlockDetectedError);
            expect(attemptCount).toBe(2);
            expect(afterRollbackRunCount).toBe(1);
        });
    });

    describe("a swallowed class-40 failure behaves exactly like an unswallowed one", () => {
        // Regression class: the commit path once trusted a resolving
        // callback and sent COMMIT on the aborted session. The settler
        // now refuses — and when the swallowed cause is retryable, it
        // throws the CAUSE itself, so the retry loop cannot tell a
        // swallowed deadlock from a thrown one.
        test("swallow-and-return with a retryable cause and retries armed — the loop re-runs and the second attempt commits", async () => {
            const harness = buildRetryHarness();
            let attemptCount = 0;

            const resolvedValue = await harness.runner.runCallbackTransaction(async (transaction) =>
            {
                attemptCount += 1;
                harness.builtConnections[0]?.scriptFailureFor("doomed insert attempt 1", deadlock(1));

                try
                {
                    // The attempt-varying text makes the scripted
                    // failure fire on the FIRST attempt only — the
                    // pool re-serves the same fake connection, so a
                    // fixed fragment would doom every attempt.
                    await transaction.insert(`doomed insert attempt ${attemptCount}`);
                }
                catch
                {
                    // Swallowed deliberately — then RETURN.
                }

                return `resolved on attempt ${attemptCount}`;
            }, { retries: 1 }, null);

            expect(resolvedValue).toBe("resolved on attempt 2");
            expect(attemptCount).toBe(2);
            expect(harness.allTexts()).toEqual([
                "begin",
                "doomed insert attempt 1",
                "rollback",
                "begin",
                "doomed insert attempt 2",
                "commit",
            ]);
        });

        test("swallow-and-return with a retryable cause and NO retries — the typed class-40 error itself surfaces, never the aborted wrapper", async () => {
            const harness = buildRetryHarness();
            const swallowedDeadlock = deadlock(1);

            let observedFailure: unknown = null;
            try
            {
                await harness.runner.runCallbackTransaction(async (transaction) =>
                {
                    harness.builtConnections[0]?.scriptFailureFor("doomed insert", swallowedDeadlock);

                    try
                    {
                        await transaction.insert("doomed insert");
                    }
                    catch
                    {
                        // Swallowed deliberately — then RETURN.
                    }
                }, undefined, null);
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBe(swallowedDeadlock);
            expect(harness.allTexts()).toEqual(["begin", "doomed insert", "rollback"]);
        });

        test("swallow-and-return with a NON-retryable cause never retries even when retries are armed — the aborted wrapper carries the cause", async () => {
            const harness = buildRetryHarness();
            const swallowedFailure = new QueryExecutionError(
                "duplicate key value violates unique constraint",
                { sqlState: "23505", sql: "doomed insert", parameterCount: 0 }
            );
            let attemptCount = 0;

            let observedFailure: unknown = null;
            try
            {
                await harness.runner.runCallbackTransaction(async (transaction) =>
                {
                    attemptCount += 1;
                    harness.builtConnections[0]?.scriptFailureFor("doomed insert", swallowedFailure);

                    try
                    {
                        await transaction.insert("doomed insert");
                    }
                    catch
                    {
                        // Swallowed deliberately — then RETURN.
                    }
                }, { retries: 2 }, null);
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(TransactionAbortedError);
            expect((observedFailure as TransactionAbortedError).cause).toBe(swallowedFailure);
            expect(attemptCount).toBe(1);
        });
    });
});
