import { describe, expect, test } from "bun:test";

import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { DeadlockDetectedError } from "@voltis/modules/Database/Errors/DeadlockDetectedError";
import { FakeDriver } from "@voltis/modules/Testing/Internal/Database/FakeDriver";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { TransactionAbortedError } from "@voltis/modules/Database/Errors/TransactionAbortedError";
import { TransactionOptionsInvalidError } from "@voltis/modules/Database/Errors/TransactionOptionsInvalidError";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ensureTestLoggerBootstrapped, installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import type { TransactionOptions } from "@voltis/modules/Database/Types/TransactionOptions";

ensureTestLoggerBootstrapped();

type SavepointHarness = {
    readonly manager: DatabaseManager;
    readonly connection: DatabaseConnection;
    readonly openedConnections: FakeDriverConnection[];
    allTexts(): readonly string[];
};

function buildHarness(): SavepointHarness
{
    const openedConnections: FakeDriverConnection[] = [];
    const driver = new FakeDriver({
        configureNewConnection: (fakeConnection) =>
        {
            fakeConnection.scriptDefaultResult({ rows: [{ answer: 1 }], affectedCount: 1 });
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

/** The error a promise rejected with, or `null` when it resolved. */
async function failureOf(work: Promise<unknown>): Promise<unknown>
{
    try
    {
        await work;

        return null;
    }
    catch (thrown)
    {
        return thrown;
    }
}

function scriptedQueryFailure(fragmentText: string): QueryExecutionError
{
    return new QueryExecutionError(
        "duplicate key value violates unique constraint",
        { sqlState: "23505", sql: fragmentText, parameterCount: 0 }
    );
}

describe("savepoint scopes", () => {
    describe("trx.savepoint — the deliberate boundary", () => {
        test("a succeeding scope wraps its work in savepoint/release and passes the value through", async () => {
            const harness = buildHarness();

            const scopeValue = await harness.connection.transaction(async (transaction) =>
            {
                return await transaction.savepoint(async () =>
                {
                    await transaction.insert("insert inside the scope");

                    return "scope-value";
                });
            });

            expect(scopeValue).toBe("scope-value");
            expect(harness.allTexts()).toEqual([
                "begin",
                'savepoint "voltis_savepoint_1"',
                "insert inside the scope",
                'release savepoint "voltis_savepoint_1"',
                "commit",
            ]);
        });

        test("a failing scope rolls back TO the savepoint, rethrows, and the outer transaction carries on to COMMIT", async () => {
            const harness = buildHarness();

            await harness.connection.transaction(async (transaction) =>
            {
                await transaction.insert("outer work before");
                harness.openedConnections[0]?.scriptFailureFor("doomed insert", scriptedQueryFailure("doomed insert"));

                let scopeFailure: unknown = null;
                try
                {
                    await transaction.savepoint(async () =>
                    {
                        await transaction.insert("doomed insert");
                    });
                }
                catch (thrown)
                {
                    scopeFailure = thrown;
                }

                // The scope rethrew the ORIGINAL statement failure — the
                // caller catches the real error, not a wrapper.
                expect(scopeFailure).toBeInstanceOf(QueryExecutionError);
                expect((scopeFailure as QueryExecutionError).sqlState).toBe("23505");

                // …and the transaction is healthy again: Postgres's own
                // recovery ran, so further work and the commit succeed.
                await transaction.insert("outer work after");
            });

            expect(harness.allTexts()).toEqual([
                "begin",
                "outer work before",
                'savepoint "voltis_savepoint_1"',
                "doomed insert",
                'rollback to savepoint "voltis_savepoint_1"',
                'release savepoint "voltis_savepoint_1"',
                "outer work after",
                "commit",
            ]);
        });

        test("work that SWALLOWS its own failure exits the scope as TransactionAbortedError — a value built on rolled-back work would be a lie", async () => {
            const harness = buildHarness();

            await harness.connection.transaction(async (transaction) =>
            {
                harness.openedConnections[0]?.scriptFailureFor("swallowed insert", scriptedQueryFailure("swallowed insert"));

                let scopeExit: unknown = null;
                try
                {
                    await transaction.savepoint(async () =>
                    {
                        try
                        {
                            await transaction.insert("swallowed insert");
                        }
                        catch
                        {
                            // The classic "log it and carry on" mistake,
                            // demonstrated deliberately.
                        }

                        return "a value built on work that no longer exists";
                    });
                }
                catch (thrown)
                {
                    scopeExit = thrown;
                }

                expect(scopeExit).toBeInstanceOf(TransactionAbortedError);
                expect((scopeExit as TransactionAbortedError).cause).toBeInstanceOf(QueryExecutionError);

                // The recovery still ran — the outer transaction stays
                // usable after the honest refusal.
                await transaction.insert("outer continues");
            });

            expect(harness.allTexts()).toContain('rollback to savepoint "voltis_savepoint_1"');
            expect(harness.allTexts()).toContain("outer continues");
        });

        test("work that swallows a CLASS-40 failure exits the scope as the typed error ITSELF — the wrapper would hide it from the retry rule", async () => {
            // Regression: this exit used to wrap every swallowed cause
            // in TransactionAbortedError, so a swallowed deadlock never
            // matched the retry loop's class check and the declared
            // retries silently did not happen.
            const harness = buildHarness();
            const swallowedDeadlock = new DeadlockDetectedError(
                "deadlock detected",
                { sqlState: "40P01", sql: "swallowed contended update", parameterCount: 0 }
            );

            let observedFailure: unknown = null;
            try
            {
                await harness.connection.transaction(async (transaction) =>
                {
                    harness.openedConnections[0]?.scriptFailureFor("swallowed contended update", swallowedDeadlock);

                    await transaction.savepoint(async () =>
                    {
                        try
                        {
                            await transaction.update("swallowed contended update");
                        }
                        catch
                        {
                            // The swallow the scope exit must see through.
                        }
                    });
                });
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            // The scope exit surfaces the class-40 as itself — same
            // rule as the settler's commit refusal — and the pierce
            // still holds: no savepoint recovery, transaction-level
            // rollback only.
            expect(observedFailure).toBe(swallowedDeadlock);
            expect(harness.allTexts()).not.toContain('rollback to savepoint "voltis_savepoint_1"');
            expect(harness.allTexts()).toContain("rollback");
        });

        test("three scopes deep with mixed outcomes — names stack monotonically and each exit matches its scope's fate", async () => {
            const harness = buildHarness();

            await harness.connection.transaction(async (transaction) =>
            {
                await transaction.savepoint(async () =>
                {
                    await transaction.insert("depth one work");

                    await transaction.savepoint(async () =>
                    {
                        await transaction.insert("depth two work");
                        harness.openedConnections[0]?.scriptFailureFor("depth three", scriptedQueryFailure("depth three"));

                        let deepestFailure: unknown = null;
                        try
                        {
                            await transaction.savepoint(async () =>
                            {
                                await transaction.insert("depth three work");
                            });
                        }
                        catch (thrown)
                        {
                            deepestFailure = thrown;
                        }

                        expect(deepestFailure).toBeInstanceOf(QueryExecutionError);
                        await transaction.insert("depth two continues");
                    });
                });
            });

            expect(harness.allTexts()).toEqual([
                "begin",
                'savepoint "voltis_savepoint_1"',
                "depth one work",
                'savepoint "voltis_savepoint_2"',
                "depth two work",
                'savepoint "voltis_savepoint_3"',
                "depth three work",
                'rollback to savepoint "voltis_savepoint_3"',
                'release savepoint "voltis_savepoint_3"',
                "depth two continues",
                'release savepoint "voltis_savepoint_2"',
                'release savepoint "voltis_savepoint_1"',
                "commit",
            ]);
        });

        test("a class-40 failure inside a scope PIERCES it — no recovery is attempted and it reaches the outermost caller intact", async () => {
            const harness = buildHarness();
            const scopedDeadlock = new DeadlockDetectedError(
                "deadlock detected",
                { sqlState: "40P01", sql: "update contended", parameterCount: 0 }
            );

            let observedFailure: unknown = null;
            try
            {
                await harness.connection.transaction(async (transaction) =>
                {
                    harness.openedConnections[0]?.scriptFailureFor("update contended", scopedDeadlock);

                    await transaction.savepoint(async () =>
                    {
                        await transaction.update("update contended");
                    });
                });
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            // Savepoint recovery cannot clear a class-40 — Postgres
            // taints the whole transaction — so the runner sends no
            // rollback-to and lets the retryable unit surface whole.
            expect(observedFailure).toBe(scopedDeadlock);
            expect(harness.allTexts()).not.toContain('rollback to savepoint "voltis_savepoint_1"');
            expect(harness.allTexts()).toContain("rollback");
        });

        test("entering a scope on an already-aborted transaction is refused with the typed error before any savepoint is sent", async () => {
            const harness = buildHarness();

            let transactionOutcome: unknown = null;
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
                        // Swallowed deliberately — the transaction is aborted.
                    }

                    let scopeEntry: unknown = null;
                    try
                    {
                        await transaction.savepoint(async () => undefined);
                    }
                    catch (thrown)
                    {
                        scopeEntry = thrown;
                    }

                    expect(scopeEntry).toBeInstanceOf(TransactionAbortedError);
                    expect(harness.allTexts()).not.toContain('savepoint "voltis_savepoint_1"');
                    throw new Error("roll the demo transaction back");
                });
            }
            catch (thrown)
            {
                transactionOutcome = thrown;
            }

            expect((transactionOutcome as Error).message).toBe("roll the demo transaction back");
        });
    });

    describe("nested transaction() — composition and its option checks", () => {
        test("equal nested options compose silently — absent-or-equal is the contract, and equal passes", async () => {
            const harness = buildHarness();

            await harness.connection.transaction(async () =>
            {
                await harness.connection.transaction(async () => undefined, {
                    isolation: "serializable",
                    statementTimeoutMs: 5_000,
                });
            }, { isolation: "serializable", statementTimeoutMs: 5_000 });

            expect(harness.allTexts()).toContain('savepoint "voltis_savepoint_1"');
        });

        test.each([
            ["isolation", { isolation: "serializable" } satisfies TransactionOptions],
            ["readOnly", { readOnly: true } satisfies TransactionOptions],
            ["deferrable", { deferrable: true } satisfies TransactionOptions],
            ["statementTimeoutMs", { statementTimeoutMs: 9_000 } satisfies TransactionOptions],
            ["lockTimeoutMs", { lockTimeoutMs: 9_000 } satisfies TransactionOptions],
            ["idleInTransactionTimeoutMs", { idleInTransactionTimeoutMs: 9_000 } satisfies TransactionOptions],
            ["afterCommitHookFailure", { afterCommitHookFailure: "throw" } satisfies TransactionOptions],
        ])("a nested '%s' that disagrees with the transaction throws naming the option and both values", async (optionName, nestedOptions) => {
            const harness = buildHarness();

            let observedFailure: unknown = null;
            try
            {
                await harness.connection.transaction(async () =>
                {
                    await harness.connection.transaction(async () => undefined, nestedOptions);
                });
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(TransactionOptionsInvalidError);
            expect((observedFailure as TransactionOptionsInvalidError).optionName).toBe(optionName);
            expect((observedFailure as TransactionOptionsInvalidError).message).toContain("absent or equal");
        });

        test("a nested value disagreeing with an EXPLICITLY SET outer value names both sides — the message carries the two values", async () => {
            // The matrix above uses an ABSENT outer, so this pins the
            // other mismatch shape: the transaction runs serializable
            // and the nested call asks for repeatable read.
            const harness = buildHarness();

            let observedFailure: unknown = null;
            try
            {
                await harness.connection.transaction(async () =>
                {
                    await harness.connection.transaction(async () => undefined, { isolation: "repeatable read" });
                }, { isolation: "serializable" });
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(TransactionOptionsInvalidError);
            expect((observedFailure as TransactionOptionsInvalidError).optionName).toBe("isolation");
            expect((observedFailure as TransactionOptionsInvalidError).message).toContain("Nested value: repeatable read");
            expect((observedFailure as TransactionOptionsInvalidError).message).toContain("transaction's value: serializable");
        });

        test("an absent outer value renders as '(not set on the transaction)' — never a bare 'null' or 'false' in the teaching", async () => {
            const harness = buildHarness();

            let observedFailure: unknown = null;
            try
            {
                await harness.connection.transaction(async () =>
                {
                    await harness.connection.transaction(async () => undefined, { readOnly: true });
                });
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(TransactionOptionsInvalidError);
            expect((observedFailure as TransactionOptionsInvalidError).message).toContain("transaction's value: (not set on the transaction)");
        });
    });

    describe("a recovery that fails is reported by the statement that failed", () => {
        test("a failed ROLLBACK TO SAVEPOINT says the rollback failed — the scope's work is still in place", async () => {
            const capturedLogs = installCapturingLogger();
            const harness = buildHarness();

            try
            {
                const transactionFailure = await failureOf(harness.connection.transaction(async (transaction) =>
                {
                    harness.openedConnections[0]?.scriptFailureFor("rollback to savepoint", scriptedQueryFailure("rollback to savepoint"));

                    const scopeFailure = await failureOf(transaction.savepoint(async () =>
                    {
                        throw new Error("the scope fails");
                    }));

                    expect((scopeFailure as Error).message).toBe("the scope fails");
                }));
                await log().flush();

                // The failed recovery left the transaction aborted, so it could not commit.
                expect(transactionFailure).toBeInstanceOf(TransactionAbortedError);

                const [recoveryWarning] = capturedLogs.transport.records().filter((record) => record.context["savepoint"] === "voltis_savepoint_1" && record.levelName === "WARN");

                expect(recoveryWarning?.message).toContain("Rolling back to savepoint 'voltis_savepoint_1' on 'primary' failed");
                expect(recoveryWarning?.context["failedStatement"]).toBe("ROLLBACK TO SAVEPOINT");
            }
            finally
            {
                capturedLogs.restore();
            }
        });

        test("a RELEASE that fails after ROLLBACK TO succeeded says the scope DID roll back — its listeners have already run", async () => {
            // The two failures leave different things standing, so the
            // warning must not call a completed rollback a failed one.
            const capturedLogs = installCapturingLogger();
            const harness = buildHarness();

            try
            {
                const transactionFailure = await failureOf(harness.connection.transaction(async (transaction) =>
                {
                    harness.openedConnections[0]?.scriptFailureFor('release savepoint "voltis_savepoint_1"', scriptedQueryFailure("release"));

                    const scopeFailure = await failureOf(transaction.savepoint(async () =>
                    {
                        throw new Error("the scope fails");
                    }));

                    expect((scopeFailure as Error).message).toBe("the scope fails");
                }));
                await log().flush();

                expect(transactionFailure).toBeInstanceOf(TransactionAbortedError);

                const [recoveryWarning] = capturedLogs.transport.records().filter((record) => record.context["savepoint"] === "voltis_savepoint_1" && record.levelName === "WARN");

                expect(recoveryWarning?.message).toContain("Savepoint 'voltis_savepoint_1' on 'primary' rolled back, but releasing it failed");
                expect(recoveryWarning?.context["failedStatement"]).toBe("RELEASE SAVEPOINT");
            }
            finally
            {
                capturedLogs.restore();
            }
        });
    });
});
