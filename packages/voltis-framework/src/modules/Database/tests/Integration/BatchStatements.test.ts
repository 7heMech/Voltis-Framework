import { describe, expect, test } from "bun:test";

import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { DeadlockDetectedError } from "@voltis/modules/Database/Errors/DeadlockDetectedError";
import { FakeDriver } from "@voltis/modules/Testing/Internal/Database/FakeDriver";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { SqlCompilationError } from "@voltis/modules/Database/Errors/SqlCompilationError";
import { TransactionAbortedError } from "@voltis/modules/Database/Errors/TransactionAbortedError";
import { TransactionOptionsInvalidError } from "@voltis/modules/Database/Errors/TransactionOptionsInvalidError";
import { TransactionSettledError } from "@voltis/modules/Database/Errors/TransactionSettledError";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { BatchOptions } from "@voltis/modules/Database/Types/BatchOptions";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { DatabaseTransaction } from "@voltis/modules/Database/Transactions/DatabaseTransaction";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";

ensureTestLoggerBootstrapped();

type BatchHarness = {
    readonly manager: DatabaseManager;
    readonly connection: DatabaseConnection;
    readonly openedConnections: FakeDriverConnection[];
    allTexts(): readonly string[];
};

/**
 * The pool builds connections lazily, so any scripting a case needs
 * (a failure, a null count) must land at connection BUILD time — the
 * `scriptConnection` seam runs inside the driver's
 * `configureNewConnection` before the default result is applied only
 * when the case supplies nothing.
 */
function buildHarness(scriptConnection?: (fakeConnection: FakeDriverConnection) => void): BatchHarness
{
    const openedConnections: FakeDriverConnection[] = [];
    const driver = new FakeDriver({
        configureNewConnection: (fakeConnection) =>
        {
            if (scriptConnection === undefined)
            {
                fakeConnection.scriptDefaultResult({ rows: [{ answer: 1 }], affectedCount: 1 });
            }
            else
            {
                scriptConnection(fakeConnection);
            }

            openedConnections.push(fakeConnection);
        },
    });

    const container = createTestServiceContainer();
    container.registerFrameworkRequestScopedFactory(
        DatabaseRequestState,
        () => new DatabaseRequestState(),
        "DatabaseRequestState"
    );

    const manager = new DatabaseManager(
        {
            default: "primary",
            bootCheck: "off",
            connections: {
                primary: { driver: "postgres", host: "primary.internal", database: "app_db", username: "app_user" },
            },
        },
        container,
        "fallback-app",
        driver,
        makePaginationSettings()
    );

    return {
        manager,
        connection: manager.connection(),
        openedConnections,
        allTexts: (): readonly string[] =>
            openedConnections.flatMap(
                (fakeConnection) => fakeConnection.executedStatements.map((statement) => statement.text)
            ),
    };
}

function scriptedQueryFailure(fragmentText: string): QueryExecutionError
{
    return new QueryExecutionError(
        "division by zero",
        { sqlState: "22012", sql: fragmentText, parameterCount: 0 }
    );
}

describe("batch statements", () => {
    describe("the atomic default — one transaction over the list", () => {
        test("results come back per statement, in order, wrapped in begin/commit — and each statement travels with its OWN binds, both styles", async () => {
            const harness = buildHarness();

            const results = await harness.connection.batch([
                ["select the rows"],
                ["update the counts", ["positional-bind"]],
                ["insert named :label", { label: "named-bind" }],
            ]);

            expect(results).toHaveLength(3);
            expect(results[0]?.rows).toEqual([{ answer: 1 }]);
            expect(results[1]?.affectedCount).toBe(1);

            expect(harness.allTexts()).toEqual([
                "begin",
                "select the rows",
                "update the counts",
                "insert named $1",
                "commit",
            ]);

            const recordedStatements = harness.openedConnections[0]?.executedStatements ?? [];
            expect(recordedStatements[2]?.parameters).toEqual(["positional-bind"]);
            expect(recordedStatements[3]?.parameters).toEqual(["named-bind"]);
        });

        test("a null affectedCount survives to the result — absence never becomes a fake zero", async () => {
            const harness = buildHarness((fakeConnection) =>
            {
                fakeConnection.scriptDefaultResult({ rows: [{ answer: 1 }], affectedCount: null });
            });

            const results = await harness.connection.batch([["select with no count"]]);

            expect(results[0]?.affectedCount).toBeNull();
        });

        test("the whole list compiles BEFORE any socket is touched — a bad named bind throws with zero statements executed, zero connections opened", async () => {
            const harness = buildHarness();

            let compileFailure: unknown = null;
            try
            {
                await harness.connection.batch([
                    ["select 1"],
                    ["select :missing", {}],
                ]);
            }
            catch (thrown)
            {
                compileFailure = thrown;
            }

            expect(compileFailure).toBeInstanceOf(SqlCompilationError);
            expect((compileFailure as SqlCompilationError).parameterName).toBe("missing");
            expect((compileFailure as SqlCompilationError).message).toContain("has no matching key");
            expect(harness.openedConnections).toHaveLength(0);
        });

        test("a mid-list failure rolls the whole batch back — later statements never run and the error's own sql identifies the stop", async () => {
            const scriptedFailure = scriptedQueryFailure("second statement divides");
            const harness = buildHarness((fakeConnection) =>
            {
                fakeConnection.scriptDefaultResult({ rows: [], affectedCount: 1 });
                fakeConnection.scriptFailureFor("second statement divides", scriptedFailure);
            });

            let observedFailure: unknown = null;
            try
            {
                await harness.connection.batch([
                    ["first statement applies"],
                    ["second statement divides"],
                    ["third statement never runs"],
                ]);
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBe(scriptedFailure);
            expect((observedFailure as QueryExecutionError).sql).toContain("second statement");
            expect(harness.allTexts()).toEqual([
                "begin",
                "first statement applies",
                "second statement divides",
                "rollback",
            ]);
        });

        test("transaction options reach the batch's begin recipe — a batch is a transaction and every span option applies", async () => {
            const harness = buildHarness();

            await harness.connection.batch(
                [["the governed statement"]],
                { isolation: "serializable", readOnly: true, statementTimeoutMs: 5_000 }
            );

            expect(harness.allTexts()).toEqual([
                "begin isolation level serializable read only",
                "select set_config('statement_timeout', $1, true)",
                "the governed statement",
                "commit",
            ]);
            expect(harness.openedConnections[0]?.executedStatements[1]?.parameters).toEqual(["5000"]);
        });
    });

    describe("batches inside transactions — composition", () => {
        test("a connection-level batch inside an ambient transaction composes as a savepoint scope", async () => {
            const harness = buildHarness();

            await harness.connection.transaction(async () =>
            {
                await harness.connection.batch([["batched inside the transaction"]]);
            });

            expect(harness.allTexts()).toEqual([
                "begin",
                'savepoint "voltis_savepoint_1"',
                "batched inside the transaction",
                'release savepoint "voltis_savepoint_1"',
                "commit",
            ]);
        });

        test("trx.batch is savepoint-scoped on the handle — all-or-nothing within the transaction, option-free by design", async () => {
            const harness = buildHarness();

            const results = await harness.connection.transaction(async (transaction) =>
            {
                return await transaction.batch([
                    ["first in the scope"],
                    ["second in the scope"],
                ]);
            });

            expect(results).toHaveLength(2);
            expect(harness.allTexts()).toEqual([
                "begin",
                'savepoint "voltis_savepoint_1"',
                "first in the scope",
                "second in the scope",
                'release savepoint "voltis_savepoint_1"',
                "commit",
            ]);
        });
    });

    describe("atomic: false — the held-session script path", () => {
        test("runs on ONE held connection with NO begin or commit — the session is shared, the statements are bare", async () => {
            const harness = buildHarness();

            const results = await harness.connection.batch(
                [
                    ["create the temp table"],
                    ["fill the temp table"],
                ],
                { atomic: false }
            );

            expect(results).toHaveLength(2);
            expect(harness.openedConnections).toHaveLength(1);
            expect(harness.allTexts()).toEqual([
                "create the temp table",
                "fill the temp table",
            ]);
        });

        test("the first failure stops the list — earlier statements stay applied, later ones never run, and there is no rollback to send", async () => {
            const scriptedFailure = scriptedQueryFailure("failing non-atomic statement");
            const harness = buildHarness((fakeConnection) =>
            {
                fakeConnection.scriptDefaultResult({ rows: [], affectedCount: 1 });
                fakeConnection.scriptFailureFor("failing non-atomic statement", scriptedFailure);
            });

            let observedFailure: unknown = null;
            try
            {
                await harness.connection.batch(
                    [
                        ["applied before the stop"],
                        ["failing non-atomic statement"],
                        ["never reached"],
                    ],
                    { atomic: false }
                );
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBe(scriptedFailure);
            expect(harness.allTexts()).toEqual([
                "applied before the stop",
                "failing non-atomic statement",
            ]);
        });

        test.each([
            ["isolation", { atomic: false, isolation: "serializable" } satisfies BatchOptions],
            ["readOnly", { atomic: false, readOnly: true } satisfies BatchOptions],
            ["deferrable", { atomic: false, deferrable: true } satisfies BatchOptions],
            ["retries", { atomic: false, retries: 2 } satisfies BatchOptions],
            ["statementTimeoutMs", { atomic: false, statementTimeoutMs: 1_000 } satisfies BatchOptions],
            ["lockTimeoutMs", { atomic: false, lockTimeoutMs: 1_000 } satisfies BatchOptions],
            ["idleInTransactionTimeoutMs", { atomic: false, idleInTransactionTimeoutMs: 1_000 } satisfies BatchOptions],
            ["afterCommitHookFailure", { atomic: false, afterCommitHookFailure: "log" } satisfies BatchOptions],
        ])("'%s' beside atomic: false is refused naming the option — without a transaction there is no span for it to apply to", async (optionName, batchOptions) => {
            const harness = buildHarness();

            let observedFailure: unknown = null;
            try
            {
                await harness.connection.batch([["select 1"]], batchOptions);
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(TransactionOptionsInvalidError);
            expect((observedFailure as TransactionOptionsInvalidError).optionName).toBe(optionName);
            expect((observedFailure as TransactionOptionsInvalidError).message).toContain("atomic: false");
            expect(harness.openedConnections).toHaveLength(0);
        });

        test("atomic: false inside an ambient transaction joins it — atomicity is the transaction's, not the batch's", async () => {
            const harness = buildHarness();

            await harness.connection.transaction(async () =>
            {
                await harness.connection.batch([["joins the ambient span"]], { atomic: false });
            });

            expect(harness.openedConnections).toHaveLength(1);
            expect(harness.allTexts()).toEqual([
                "begin",
                "joins the ambient span",
                "commit",
            ]);
        });
    });

    describe("the read-pinned view", () => {
        test("a read-pinned atomic batch without readOnly is refused with the BATCH spelling — before any socket", async () => {
            // The default batch IS a transaction, so the read-pin rule
            // applies — but the teaching must name batch(), the API
            // the caller actually used, not transaction().
            const harness = buildHarness();

            let observedFailure: unknown = null;
            try
            {
                await harness.connection.read.batch([["select report rows"]]);
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(TransactionOptionsInvalidError);
            expect((observedFailure as TransactionOptionsInvalidError).optionName).toBe("readOnly");
            expect((observedFailure as TransactionOptionsInvalidError).message).toContain("db().read.batch(statements, { readOnly: true })");
            expect((observedFailure as TransactionOptionsInvalidError).message).toContain("atomic: false");
            expect(harness.openedConnections).toHaveLength(0);

            // An EMPTY read-pinned atomic batch refuses identically —
            // the empty short-circuit never bypasses the rule.
            let emptyListFailure: unknown = null;
            try
            {
                await harness.connection.read.batch([]);
            }
            catch (thrown)
            {
                emptyListFailure = thrown;
            }
            expect(emptyListFailure).toBeInstanceOf(TransactionOptionsInvalidError);
            expect((emptyListFailure as TransactionOptionsInvalidError).optionName).toBe("readOnly");
        });

        test("the two working read-pinned spellings: readOnly: true runs a read-only transaction, and atomic: false runs bare statements", async () => {
            const declaredModeHarness = buildHarness();
            await declaredModeHarness.connection.read.batch(
                [["select declared read only"]],
                { readOnly: true }
            );
            expect(declaredModeHarness.allTexts()).toEqual([
                "begin read only",
                "select declared read only",
                "commit",
            ]);

            const nonAtomicHarness = buildHarness();
            await nonAtomicHarness.connection.read.batch([["select non-atomic"]], { atomic: false });
            expect(nonAtomicHarness.allTexts()).toEqual(["select non-atomic"]);
        });

        test("inside an ambient transaction a read-pinned batch composes as a savepoint scope — the pin question never arises", async () => {
            const harness = buildHarness();

            await harness.connection.transaction(async () =>
            {
                await harness.connection.read.batch([["batched through the pinned view"]]);
            });

            expect(harness.allTexts()).toEqual([
                "begin",
                'savepoint "voltis_savepoint_1"',
                "batched through the pinned view",
                'release savepoint "voltis_savepoint_1"',
                "commit",
            ]);
        });
    });

    describe("edges and composition", () => {
        test("an empty list resolves to an empty result with zero connections acquired", async () => {
            const harness = buildHarness();

            const results = await harness.connection.batch([]);

            expect(results).toEqual([]);
            expect(harness.openedConnections).toHaveLength(0);
        });

        test("an empty list still validates its options — option validity is data-independent, so nothing resolves in silence", async () => {
            // Regression: the empty-list short-circuit once ran before
            // any option validation, so a defeated or invalid option on
            // a generated-but-empty list resolved clean in dev and
            // shipped — surfacing only on the first run with rows.
            const harness = buildHarness();

            let defeatedOptionFailure: unknown = null;
            try
            {
                await harness.connection.batch([], { atomic: false, retries: 2 });
            }
            catch (thrown)
            {
                defeatedOptionFailure = thrown;
            }
            expect(defeatedOptionFailure).toBeInstanceOf(TransactionOptionsInvalidError);
            expect((defeatedOptionFailure as TransactionOptionsInvalidError).optionName).toBe("retries");
            expect((defeatedOptionFailure as TransactionOptionsInvalidError).message).toContain("atomic: false");

            let invalidOptionFailure: unknown = null;
            try
            {
                await harness.connection.batch([], { isolation: "snapshot" as never });
            }
            catch (thrown)
            {
                invalidOptionFailure = thrown;
            }
            expect(invalidOptionFailure).toBeInstanceOf(TransactionOptionsInvalidError);
            expect((invalidOptionFailure as TransactionOptionsInvalidError).optionName).toBe("isolation");

            // Valid options on an empty list still resolve to [] with
            // zero connections acquired.
            expect(await harness.connection.batch([], { isolation: "serializable" })).toEqual([]);
            expect(harness.openedConnections).toHaveLength(0);
        });

        test("an empty list inside an ambient transaction runs the NESTED option checks — a disagreeing option refuses exactly like a full list", async () => {
            const harness = buildHarness();

            let observedFailure: unknown = null;
            await harness.connection.transaction(async () =>
            {
                try
                {
                    await harness.connection.batch([], { isolation: "serializable" });
                }
                catch (thrown)
                {
                    observedFailure = thrown;
                }
            });

            expect(observedFailure).toBeInstanceOf(TransactionOptionsInvalidError);
            expect((observedFailure as TransactionOptionsInvalidError).optionName).toBe("isolation");
            expect((observedFailure as TransactionOptionsInvalidError).message).toContain("absent or equal");
        });

        test("trx.batch([]) on a settled handle refuses with the settled error — the usability guard survives the empty short-circuit", async () => {
            const harness = buildHarness();
            let capturedTransaction: DatabaseTransaction | null = null;

            await harness.connection.transaction(async (transaction) =>
            {
                capturedTransaction = transaction;
            });

            let observedFailure: unknown = null;
            try
            {
                // The cast reopens the closure-assigned union — control
                // flow cannot see the callback's assignment.
                await (capturedTransaction as DatabaseTransaction | null)?.batch([]);
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(TransactionSettledError);
        });

        test("batch([]) joining an ABORTED ambient transaction refuses with the typed error — on the atomic AND non-atomic arms alike", async () => {
            // Regression: the empty short-circuit validated options
            // but skipped the ambient usability guard, so batch([])
            // inside an aborted transaction resolved [] while
            // batch([oneRow]) and trx.batch([]) both threw — the
            // "option validity is data-independent" principle applied
            // to only one of the two data-independent guards.
            const harness = buildHarness();

            let atomicEmptyFailure: unknown = null;
            let nonAtomicEmptyFailure: unknown = null;
            let transactionExit: unknown = null;
            try
            {
                await harness.connection.transaction(async (transaction) =>
                {
                    harness.openedConnections[0]?.scriptFailureFor("aborting insert", scriptedQueryFailure("aborting insert"));

                    try
                    {
                        await transaction.insert("aborting insert");
                    }
                    catch
                    {
                        // Swallowed — the transaction is now aborted.
                    }

                    try
                    {
                        await harness.connection.batch([]);
                    }
                    catch (thrown)
                    {
                        atomicEmptyFailure = thrown;
                    }

                    try
                    {
                        await harness.connection.batch([], { atomic: false });
                    }
                    catch (thrown)
                    {
                        nonAtomicEmptyFailure = thrown;
                    }
                });
            }
            catch (thrown)
            {
                transactionExit = thrown;
            }

            expect(atomicEmptyFailure).toBeInstanceOf(TransactionAbortedError);
            expect(nonAtomicEmptyFailure).toBeInstanceOf(TransactionAbortedError);

            // The transaction itself still exits aborted, as ever.
            expect(transactionExit).toBeInstanceOf(TransactionAbortedError);
        });

        test("a batch inside a savepoint inside a retried transaction — the full composed sequence, attempt by attempt", async () => {
            const harness = buildHarness();
            let attemptNumber = 0;

            // Callback-side deadlock: the runner dispatches retry on
            // instanceof and cannot tell callback-origin from
            // driver-origin — while a scripted driver failure would fire
            // on EVERY attempt (the pool re-serves the same fake
            // connection), which would defeat a recovery case.
            await harness.connection.transaction(async (transaction) =>
            {
                attemptNumber += 1;
                if (attemptNumber === 1)
                {
                    throw new DeadlockDetectedError(
                        "deadlock detected",
                        { sqlState: "40P01", sql: "update contended", parameterCount: 0 }
                    );
                }

                await transaction.insert("outer work");

                await transaction.savepoint(async () =>
                {
                    await transaction.batch([
                        ["batched first"],
                        ["batched second", ["bind"]],
                    ]);
                });
            }, { retries: 1 });

            expect(attemptNumber).toBe(2);
            expect(harness.allTexts()).toEqual([
                // Attempt 1: doomed by the callback before any work.
                "begin",
                "rollback",
                // Attempt 2: the composed success — trx.batch is itself
                // a savepoint scope, so the explicit scope nests it as
                // savepoint 2.
                "begin",
                "outer work",
                'savepoint "voltis_savepoint_1"',
                'savepoint "voltis_savepoint_2"',
                "batched first",
                "batched second",
                'release savepoint "voltis_savepoint_2"',
                'release savepoint "voltis_savepoint_1"',
                "commit",
            ]);
        });
    });
});
