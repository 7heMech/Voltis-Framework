import { afterEach, describe, expect, test } from "bun:test";

import { AfterCommitHookError } from "@voltis/modules/Database/Errors/AfterCommitHookError";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { DeadlockDetectedError } from "@voltis/modules/Database/Errors/DeadlockDetectedError";
import { FakeDriver } from "@voltis/modules/Testing/Internal/Database/FakeDriver";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { TransactionSettledError } from "@voltis/modules/Database/Errors/TransactionSettledError";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import {
    CapturingTransport,
    ensureTestLoggerBootstrapped,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { FakeDriverConnection } from "@voltis/modules/Testing/Internal/Database/FakeDriverConnection";

ensureTestLoggerBootstrapped();

type HooksHarness = {
    readonly manager: DatabaseManager;
    readonly connection: DatabaseConnection;
    readonly openedConnections: FakeDriverConnection[];
};

function buildHarness(transactionsConfig?: DatabaseConfigShape["transactions"]): HooksHarness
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
            ...(transactionsConfig === undefined ? {} : { transactions: transactionsConfig }),
            connections: {
                primary: { driver: "postgres", host: "primary.internal", database: "app_db", username: "app_user" },
            },
        },
        container,
        "fallback-app",
        driver,
        makePaginationSettings()
    );

    return { manager, connection: manager.connection(), openedConnections };
}

let restoreLogger: (() => void) | null = null;

function captureLogs(): CapturingTransport
{
    const installed = installCapturingLogger();
    restoreLogger = installed.restore;
    log().setLevel(LogLevel.DEBUG);

    return installed.transport;
}

afterEach(() =>
{
    restoreLogger?.();
    restoreLogger = null;
});

describe("afterCommit and afterRollback hooks", () => {
    describe("when and in what order hooks run", () => {
        test("afterCommit hooks run sequentially in registration order, awaited — an async hook finishes before the next starts", async () => {
            const harness = buildHarness();
            const observedOrder: string[] = [];

            await harness.connection.transaction(async (transaction) =>
            {
                transaction.afterCommit(async () =>
                {
                    observedOrder.push("first started");
                    await new Promise((resolve) => setTimeout(resolve, 10));
                    observedOrder.push("first finished");
                });
                transaction.afterCommit(() =>
                {
                    observedOrder.push("second started");
                });
                await transaction.insert("insert to commit");
            });

            expect(observedOrder).toEqual(["first started", "first finished", "second started"]);
        });

        test("hooks run AFTER the connection is back in the pool — a slow hook must never hold a pooled connection", async () => {
            const harness = buildHarness();
            let poolStateInsideHook: { readonly inUse: number; readonly idle: number } | null = null;

            await harness.connection.transaction(async (transaction) =>
            {
                transaction.afterCommit(() =>
                {
                    const writeStats = harness.connection.stats().write;
                    poolStateInsideHook = { inUse: writeStats.inUse, idle: writeStats.idle };
                });
                await transaction.insert("insert to commit");
            });

            expect<{ readonly inUse: number; readonly idle: number } | null>(poolStateInsideHook).toEqual({ inUse: 0, idle: 1 });
        });

        test("the rollback path runs afterRollback and never afterCommit; the commit path does the opposite", async () => {
            const harness = buildHarness();
            const commitPathRuns: string[] = [];
            const rollbackPathRuns: string[] = [];

            await harness.connection.transaction(async (transaction) =>
            {
                transaction.afterCommit(() => { commitPathRuns.push("afterCommit"); });
                transaction.afterRollback(() => { commitPathRuns.push("afterRollback"); });
                await transaction.insert("committed work");
            });

            let rollbackFailure: unknown = null;
            try
            {
                await harness.connection.transaction(async (transaction) =>
                {
                    transaction.afterCommit(() => { rollbackPathRuns.push("afterCommit"); });
                    transaction.afterRollback(() => { rollbackPathRuns.push("afterRollback"); });
                    throw new Error("roll it back");
                });
            }
            catch (thrown)
            {
                rollbackFailure = thrown;
            }

            expect(commitPathRuns).toEqual(["afterCommit"]);
            expect((rollbackFailure as Error).message).toBe("roll it back");
            expect(rollbackPathRuns).toEqual(["afterRollback"]);
        });

        test("hooks registered inside a savepoint scope ride the OUTERMOST commit — a savepoint release is not durability", async () => {
            const harness = buildHarness();
            const observedOrder: string[] = [];

            await harness.connection.transaction(async (transaction) =>
            {
                await transaction.savepoint(async () =>
                {
                    transaction.afterCommit(() => { observedOrder.push("hook from the scope"); });
                });

                // The scope released, but nothing is durable yet — the
                // hook must not have run.
                observedOrder.push("callback still running");
            });

            expect(observedOrder).toEqual(["callback still running", "hook from the scope"]);
        });

        test("a savepoint scope's rollback fires NO hooks — the caller that caught the inner error already knows", async () => {
            const harness = buildHarness();
            const hookRuns: string[] = [];

            await harness.connection.transaction(async (transaction) =>
            {
                transaction.afterRollback(() => { hookRuns.push("afterRollback"); });

                try
                {
                    await transaction.savepoint(async () =>
                    {
                        throw new Error("inner failure the caller handles");
                    });
                }
                catch
                {
                    // Handled — the sanctioned catch-and-continue.
                }
            });

            // The physical transaction COMMITTED; the scope's rollback
            // fired nothing on the way.
            expect(hookRuns).toEqual([]);
        });

        test("registering a hook after settlement is refused with the settled error", async () => {
            const harness = buildHarness();
            let capturedRegistrar: ((hook: () => void) => void) | null = null;

            await harness.connection.transaction(async (transaction) =>
            {
                capturedRegistrar = (hook) => transaction.afterCommit(hook);
            });

            expect(() => capturedRegistrar?.(() => undefined)).toThrow(TransactionSettledError);
        });
    });

    describe("hooks follow the work — a rolled-back scope discards its own registrations", () => {
        test("an afterCommit hook queued inside a scope that rolls back never runs on the outer commit — a side effect for discarded work would lie", async () => {
            const harness = buildHarness();
            const hookRuns: string[] = [];

            await harness.connection.transaction(async (transaction) =>
            {
                transaction.afterCommit(() => { hookRuns.push("outer hook"); });

                try
                {
                    await transaction.savepoint(async () =>
                    {
                        transaction.afterCommit(() => { hookRuns.push("hook from the discarded scope"); });
                        throw new Error("roll the scope back");
                    });
                }
                catch
                {
                    // Handled — the sanctioned catch-and-continue.
                }

                await transaction.insert("outer work continues");
            });

            expect(hookRuns).toEqual(["outer hook"]);
        });

        test("an afterRollback hook queued inside a rolled-back scope is discarded too — even when the outer transaction later rolls back", async () => {
            const harness = buildHarness();
            const hookRuns: string[] = [];

            let observedFailure: unknown = null;
            try
            {
                await harness.connection.transaction(async (transaction) =>
                {
                    transaction.afterRollback(() => { hookRuns.push("outer afterRollback"); });

                    try
                    {
                        await transaction.savepoint(async () =>
                        {
                            transaction.afterRollback(() => { hookRuns.push("afterRollback from the discarded scope"); });
                            throw new Error("roll the scope back");
                        });
                    }
                    catch
                    {
                        // Handled — the scope's work (and its hooks) are gone.
                    }

                    throw new Error("now roll the whole transaction back");
                });
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect((observedFailure as Error).message).toBe("now roll the whole transaction back");
            expect(hookRuns).toEqual(["outer afterRollback"]);
        });

        test("an inner scope's released hooks are still discarded when an OUTER scope rolls back — the watermark nests", async () => {
            const harness = buildHarness();
            const hookRuns: string[] = [];

            await harness.connection.transaction(async (transaction) =>
            {
                try
                {
                    await transaction.savepoint(async () =>
                    {
                        await transaction.savepoint(async () =>
                        {
                            // This inner scope RELEASES cleanly…
                            transaction.afterCommit(() => { hookRuns.push("hook from the released inner scope"); });
                        });

                        // …but the outer scope's rollback discards the
                        // inner scope's work — and must take its hook
                        // with it.
                        throw new Error("roll the outer scope back");
                    });
                }
                catch
                {
                    // Handled.
                }

                await transaction.insert("outer work continues");
            });

            expect(hookRuns).toEqual([]);
        });

        test("a driver-origin class-40 piercing a scope keeps the hooks — no recovery discards them, and they fire at the terminal rollback", async () => {
            const harness = buildHarness();
            const hookRuns: string[] = [];

            let observedFailure: unknown = null;
            try
            {
                await harness.connection.transaction(async (transaction) =>
                {
                    await transaction.savepoint(async () =>
                    {
                        transaction.afterRollback(() => { hookRuns.push("afterRollback from the pierced scope"); });

                        // A STATEMENT-origin deadlock aborts the session
                        // with a retryable cause, so the scope exits
                        // doomed — no savepoint recovery runs, and no
                        // recovery means no scope-level hook discard.
                        harness.openedConnections[0]?.scriptFailureFor("update contended", new DeadlockDetectedError(
                            "deadlock detected",
                            { sqlState: "40P01", sql: "update contended", parameterCount: 0 }
                        ));
                        await transaction.update("update contended");
                    });
                });
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            // The whole TRANSACTION rolled back as one unit, so the
            // scope's afterRollback registration keeps its claim and
            // fires exactly once at the terminal settle.
            expect(observedFailure).toBeInstanceOf(DeadlockDetectedError);
            expect(hookRuns).toEqual(["afterRollback from the pierced scope"]);
        });
    });

    describe("the afterCommitHookFailure policy", () => {
        test('"log" (the default): each failing hook is logged at ERROR, the queue continues, and transaction() resolves — the commit stood', async () => {
            const capturedLogs = captureLogs();
            const harness = buildHarness();
            const hookRuns: string[] = [];

            const resolvedValue = await harness.connection.transaction(async (transaction) =>
            {
                transaction.afterCommit(() =>
                {
                    throw new Error("first hook goes bang");
                });
                transaction.afterCommit(() => { hookRuns.push("second hook still ran"); });
                await transaction.insert("committed work");

                return "resolved despite the hook";
            });
            await log().flush();

            expect(resolvedValue).toBe("resolved despite the hook");
            expect(hookRuns).toEqual(["second hook still ran"]);

            const hookFailureRecords = capturedLogs.records().filter(
                (record) => record.message.includes("afterCommit hook") && record.message.includes("failed")
            );
            expect(hookFailureRecords).toHaveLength(1);
            expect(hookFailureRecords[0]?.levelName).toBe("ERROR");
            expect(hookFailureRecords[0]?.context["hookPosition"]).toBe(1);
        });

        test('"throw": the queue stops at the FIRST failing hook and surfaces AfterCommitHookError with its position — later hooks never run', async () => {
            const harness = buildHarness();
            const hookRuns: string[] = [];

            let observedFailure: unknown = null;
            try
            {
                await harness.connection.transaction(async (transaction) =>
                {
                    transaction.afterCommit(() => { hookRuns.push("first ran"); });
                    transaction.afterCommit(() =>
                    {
                        throw new Error("second hook goes bang");
                    });
                    transaction.afterCommit(() => { hookRuns.push("third never runs"); });
                    await transaction.insert("committed work");
                }, { afterCommitHookFailure: "throw" });
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }

            expect(observedFailure).toBeInstanceOf(AfterCommitHookError);
            expect((observedFailure as AfterCommitHookError).hookPosition).toBe(2);
            expect(((observedFailure as AfterCommitHookError).cause as Error).message).toBe("second hook goes bang");
            expect(hookRuns).toEqual(["first ran"]);
        });

        test("the config default arms the policy app-wide and the per-call option overrides it", async () => {
            const harness = buildHarness({ afterCommitHookFailure: "throw" });

            // Config says "throw" — the failure surfaces…
            let configuredPolicyFailure: unknown = null;
            try
            {
                await harness.connection.transaction(async (transaction) =>
                {
                    transaction.afterCommit(() =>
                    {
                        throw new Error("bang under the configured policy");
                    });
                    await transaction.insert("committed work");
                });
            }
            catch (thrown)
            {
                configuredPolicyFailure = thrown;
            }
            expect(configuredPolicyFailure).toBeInstanceOf(AfterCommitHookError);

            // …and the per-call "log" override wins over the config.
            const overriddenValue = await harness.connection.transaction(async (transaction) =>
            {
                transaction.afterCommit(() =>
                {
                    throw new Error("bang under the per-call override");
                });
                await transaction.insert("committed work");

                return "resolved under log";
            }, { afterCommitHookFailure: "log" });
            expect(overriddenValue).toBe("resolved under log");
        });

        test("the settle log's span measures begin-to-settlement — a slow hook never inflates the pool-holding window it reports", async () => {
            // Regression: the rollback settle path once logged its
            // settle line AFTER the hooks ran, so a slow afterRollback
            // hook inflated durationMs — and could trip the
            // slowTransactionMs warning — for a transaction that was
            // holding nothing.
            const capturedLogs = captureLogs();
            const harness = buildHarness();

            let observedFailure: unknown = null;
            try
            {
                await harness.connection.transaction(async (transaction) =>
                {
                    transaction.afterRollback(async () =>
                    {
                        await new Promise((resolve) => setTimeout(resolve, 60));
                    });
                    throw new Error("roll it back");
                });
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }
            await log().flush();

            expect((observedFailure as Error).message).toBe("roll it back");

            const settleRecords = capturedLogs.records().filter(
                (record) => record.message.includes("Transaction rolled back on 'primary'")
            );
            expect(settleRecords).toHaveLength(1);

            // The transaction itself settles in a few milliseconds; the
            // 60ms hook must not be inside the reported span.
            expect(settleRecords[0]?.context["durationMs"]).toBeLessThan(50);
        });

        test("an afterRollback hook that throws is ALWAYS logged and never masks the transaction's own error — no throw mode exists there", async () => {
            const capturedLogs = captureLogs();
            const harness = buildHarness();
            const businessFailure = new Error("the failure that rolled the transaction back");

            let observedFailure: unknown = null;
            try
            {
                await harness.connection.transaction(async (transaction) =>
                {
                    transaction.afterRollback(() =>
                    {
                        throw new Error("rollback hook goes bang");
                    });
                    throw businessFailure;
                });
            }
            catch (thrown)
            {
                observedFailure = thrown;
            }
            await log().flush();

            expect(observedFailure).toBe(businessFailure);

            const hookFailureRecords = capturedLogs.records().filter(
                (record) => record.message.includes("afterRollback hook") && record.message.includes("failed")
            );
            expect(hookFailureRecords).toHaveLength(1);
            expect(hookFailureRecords[0]?.levelName).toBe("ERROR");
        });
    });
});
