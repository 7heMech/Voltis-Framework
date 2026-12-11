import { describe, expect, test } from "bun:test";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeDatabase } from "#voltis/modules/Testing/Internal/Database/FakeDatabase";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { SavepointScopeConflict } from "#voltis/modules/Database/Types/SavepointScopeConflict";
import { SavepointScopeConflictError } from "#voltis/modules/Database/Errors/SavepointScopeConflictError";
import { TransactionAbortedError } from "#voltis/modules/Database/Errors/TransactionAbortedError";
import { TransactionScope } from "#voltis/modules/Database/Transactions/TransactionScope";
import { TransactionSettledError } from "#voltis/modules/Database/Errors/TransactionSettledError";
import { archive } from "#voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import type { FakeDriverConnection } from "#voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import type { TransactionSession } from "#voltis/modules/Database/Transactions/TransactionSession";

/**
 * Savepoint scopes run one at a time. A transaction is one connection
 * with ONE savepoint stack, ordered by statement, so `Promise.all`
 * over scopes — or a statement beside an open scope — cannot be
 * represented at the server: a sibling's statement inside an open
 * savepoint is undone with it although its caller saw success, and
 * releasing one savepoint destroys every savepoint opened after it.
 * These cases pin the refusal that replaces both, and that nothing
 * refused ever reaches the wire.
 */

ensureTestLoggerBootstrapped();

/** A stream's own projection, scripted so its first pull has rows to hand back. */
const STREAM_PROJECTION_TEXT = "\"archive\".\"id\" as \"c0\"";

type ScopeHarness = {
    readonly connection: DatabaseConnection;
    readonly openedConnections: readonly FakeDriverConnection[];
    texts(): readonly string[];
};

function buildHarness(configure?: (fakeConnection: FakeDriverConnection) => void): ScopeHarness
{
    const database = FakeDatabase.create({
        fallbackApplicationName: "fallback-app",
        defaultResult: { rows: [{ answer: 1 }], affectedCount: 1 },
    });

    if (configure !== undefined)
    {
        database.prepareEachConnection((fakeConnection) => configure(fakeConnection));
    }

    return {
        connection: database.manager.connection(),
        openedConnections: database.connections,
        texts: (): readonly string[] =>
            (database.connections[0]?.executedStatements ?? []).map((statement) => statement.text),
    };
}

/** What a promise settled with: its error, or `null` when it resolved. */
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

function expectConflict(thrown: unknown, conflict: SavepointScopeConflict): SavepointScopeConflictError
{
    expect(thrown).toBeInstanceOf(SavepointScopeConflictError);

    const conflictError = thrown as SavepointScopeConflictError;

    expect(conflictError.conflict).toBe(conflict);
    expect(conflictError.connectionName).toBe("primary");

    return conflictError;
}

function activeSession(): TransactionSession
{
    const session = TransactionScope.activeSessionFor("primary");

    if (session === null)
    {
        throw new Error("expected an active transaction on 'primary'");
    }

    return session;
}

/** A promise and the function that resolves it — a hand-made barrier between branches. */
function barrier(): { readonly reached: Promise<void>; readonly open: () => void }
{
    let open: () => void = () => undefined;
    const reached = new Promise<void>((resolve) =>
    {
        open = resolve;
    });

    return { reached, open };
}

const pause = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

/**
 * `work` if it settles within the bound, or a rejection naming the
 * bound: a waiter that is never woken fails the case instead of
 * hanging the run.
 */
async function withinMilliseconds<ResultType>(work: Promise<ResultType>, milliseconds: number): Promise<ResultType>
{
    let timer: ReturnType<typeof setTimeout> | null = null;
    const expiry = new Promise<never>((_resolve, reject) =>
    {
        timer = setTimeout(() => reject(new Error(`still waiting after ${milliseconds}ms`)), milliseconds);
    });

    try
    {
        return await Promise.race([work, expiry]);
    }
    finally
    {
        if (timer !== null)
        {
            clearTimeout(timer);
        }
    }
}

/**
 * The texts from the first savepoint on — what a case's scopes and
 * their neighbours sent.
 */
function textsFromFirstSavepoint(harness: ScopeHarness): readonly string[]
{
    const texts = harness.texts();

    return texts.slice(texts.indexOf('savepoint "voltis_savepoint_1"'));
}

/**
 * Script a stream's projection with rows, so a first pull opens a
 * cursor that has something to hand back.
 */
function scriptStreamRows(fakeConnection: FakeDriverConnection): void
{
    fakeConnection.scriptResultFor(STREAM_PROJECTION_TEXT, { rows: [{ c0: 1 }, { c0: 2 }], affectedCount: 2, columnNames: ["c0"] });
}

describe("savepoint scopes run one at a time", () => {
    describe("sibling scopes under Promise.all", () => {
        test("two nested transaction() calls started together are refused before the second opens — nothing half-runs", async () => {
            // Regression: both scopes opened, the first's RELEASE
            // destroyed the second's savepoint, and the second's own
            // RELEASE failed with 3B001 — losing the whole transaction
            // even though neither scope's work failed.
            const harness = buildHarness();

            const failure = await failureOf(harness.connection.transaction(async () =>
            {
                await Promise.all([
                    harness.connection.transaction(async (transaction) =>
                    {
                        await transaction.insert("insert the left half");
                    }),
                    harness.connection.transaction(async (transaction) =>
                    {
                        await transaction.insert("insert the right half");
                    }),
                ]);
            }));

            const conflictError = expectConflict(failure, SavepointScopeConflict.OutsideOpenScope);

            expect(conflictError.message).toContain(
                "A savepoint scope was entered on connection 'primary' from outside the open savepoint scope (savepoint 'voltis_savepoint_1')"
            );
            expect(harness.texts().filter((text) => text.startsWith("savepoint"))).toEqual(['savepoint "voltis_savepoint_1"']);
            expect(harness.texts()).not.toContain("insert the right half");
            expect(harness.texts().at(-1)).toBe("rollback");
        });

        test("Promise.all over per-item savepoints is refused; the loop shape commits every item", async () => {
            const refusedHarness = buildHarness();

            const failure = await failureOf(refusedHarness.connection.transaction(async (transaction) =>
            {
                await Promise.all(["a", "b", "c"].map((itemCode) => transaction.savepoint(async () =>
                {
                    await transaction.insert(`insert item ${itemCode}`);
                })));
            }));

            expectConflict(failure, SavepointScopeConflict.OutsideOpenScope);

            const loopHarness = buildHarness();

            await loopHarness.connection.transaction(async (transaction) =>
            {
                for (const itemCode of ["a", "b", "c"])
                {
                    await transaction.savepoint(async () =>
                    {
                        await transaction.insert(`insert item ${itemCode}`);
                    });
                }
            });

            expect(loopHarness.texts().filter((text) => text.startsWith("insert item"))).toEqual([
                "insert item a",
                "insert item b",
                "insert item c",
            ]);
            expect(loopHarness.texts().at(-1)).toBe("commit");
        });
    });

    describe("statements beside an open scope", () => {
        test("a sibling's statement while another branch's scope is open is refused, and never reaches the wire; the scope commits", async () => {
            // Regression: the sibling's insert ran inside the open
            // savepoint, so the scope's rollback would have undone it
            // while the sibling's caller had already seen success.
            const harness = buildHarness();
            const scopeIsOpen = barrier();
            let siblingFailure: unknown = null;

            await harness.connection.transaction(async (transaction) =>
            {
                await Promise.all([
                    transaction.savepoint(async () =>
                    {
                        scopeIsOpen.open();
                        await transaction.insert("insert inside the scope");
                        await pause(5);
                    }),
                    (async () =>
                    {
                        await scopeIsOpen.reached;
                        siblingFailure = await failureOf(transaction.insert("insert from the sibling"));
                    })(),
                ]);
            });

            const conflictError = expectConflict(siblingFailure, SavepointScopeConflict.OutsideOpenScope);

            expect(conflictError.message).toContain("A statement was issued on connection 'primary' from outside the open savepoint scope (savepoint 'voltis_savepoint_1')");
            expect(harness.texts()).not.toContain("insert from the sibling");
            expect(harness.texts().at(-1)).toBe("commit");
        });

        test("ambient statements are held to the same rule — db() inside the sibling branch is refused too", async () => {
            const harness = buildHarness();
            const scopeIsOpen = barrier();
            let siblingFailure: unknown = null;

            await harness.connection.transaction(async (transaction) =>
            {
                await Promise.all([
                    transaction.savepoint(async () =>
                    {
                        scopeIsOpen.open();
                        await pause(5);
                    }),
                    (async () =>
                    {
                        await scopeIsOpen.reached;
                        siblingFailure = await failureOf(harness.connection.insert("ambient insert from the sibling"));
                    })(),
                ]);
            });

            expectConflict(siblingFailure, SavepointScopeConflict.OutsideOpenScope);
            expect(harness.texts()).not.toContain("ambient insert from the sibling");
        });

        test("a sibling's stream, pulled for the first time while another branch's scope is open, is refused — and no cursor opens", async () => {
            const harness = buildHarness(scriptStreamRows);
            const scopeIsOpen = barrier();
            let siblingFailure: unknown = null;

            await harness.connection.transaction(async (transaction) =>
            {
                await Promise.all([
                    transaction.savepoint(async () =>
                    {
                        scopeIsOpen.open();
                        await pause(5);
                    }),
                    (async () =>
                    {
                        await scopeIsOpen.reached;
                        siblingFailure = await failureOf(transaction.from(archive).select(archive.id).stream({ batchSize: 1 }).next());
                    })(),
                ]);
            });

            const conflictError = expectConflict(siblingFailure, SavepointScopeConflict.OutsideOpenScope);

            expect(conflictError.message).toContain("A stream was opened on connection 'primary' from outside the open savepoint scope (savepoint 'voltis_savepoint_1')");
            expect(harness.openedConnections[0]?.openedCursors).toHaveLength(0);
            expect(harness.texts().at(-1)).toBe("commit");
        });

        test("the code that opened a scope may not run statements until it awaits it", async () => {
            const harness = buildHarness();
            let parentFailure: unknown = null;

            await harness.connection.transaction(async (transaction) =>
            {
                const childScope = transaction.savepoint(async () =>
                {
                    await pause(5);
                    await transaction.insert("insert inside the child scope");
                });

                parentFailure = await failureOf(transaction.insert("insert from the parent"));
                await childScope;
                await transaction.insert("insert after awaiting the child");
            });

            expectConflict(parentFailure, SavepointScopeConflict.OutsideOpenScope);
            expect(harness.texts()).toContain("insert after awaiting the child");
            expect(harness.texts()).not.toContain("insert from the parent");
        });

        test("plain Promise.all over statements, with no scope open, stays legal and serialised", async () => {
            const harness = buildHarness();

            await harness.connection.transaction(async (transaction) =>
            {
                await Promise.all([
                    transaction.insert("first"),
                    transaction.insert("second"),
                    transaction.select("third"),
                ]);
            });

            expect(harness.texts()).toEqual(["begin", "first", "second", "third", "commit"]);
        });

        test("a nested atomic batch inside a scope is the scope's own work, and runs", async () => {
            const harness = buildHarness();

            await harness.connection.transaction(async (transaction) =>
            {
                await transaction.savepoint(async () =>
                {
                    await transaction.batch([["batched first"], ["batched second"]]);
                });
            });

            expect(harness.texts()).toContain("batched second");
            expect(harness.texts().at(-1)).toBe("commit");
        });

        test("an empty batch() from outside an open scope refuses exactly as a full one would", async () => {
            const harness = buildHarness();
            const scopeIsOpen = barrier();
            let emptyBatchFailure: unknown = null;
            let fullBatchFailure: unknown = null;

            await harness.connection.transaction(async (transaction) =>
            {
                await Promise.all([
                    transaction.savepoint(async () =>
                    {
                        scopeIsOpen.open();
                        await pause(5);
                    }),
                    (async () =>
                    {
                        await scopeIsOpen.reached;
                        emptyBatchFailure = await failureOf(transaction.batch([]));
                        fullBatchFailure = await failureOf(transaction.batch([["batched from the sibling"]]));
                    })(),
                ]);
            });

            expectConflict(emptyBatchFailure, SavepointScopeConflict.OutsideOpenScope);
            expectConflict(fullBatchFailure, SavepointScopeConflict.OutsideOpenScope);
        });
    });

    describe("a scope that finishes with a scope still open inside it", () => {
        test("rolls back — the inner scope with it — and reports child-scope-open, naming both savepoints", async () => {
            const harness = buildHarness();
            let innerScope: Promise<unknown> = Promise.resolve();
            let outerFailure: unknown = null;

            await harness.connection.transaction(async (transaction) =>
            {
                outerFailure = await failureOf(transaction.savepoint(async () =>
                {
                    innerScope = failureOf(transaction.savepoint(async () =>
                    {
                        await pause(10);
                    }));
                    await pause(1);
                }));

                await innerScope;
            });

            const conflictError = expectConflict(outerFailure, SavepointScopeConflict.ChildScopeOpen);

            expect(conflictError.message).toContain(
                "Savepoint 'voltis_savepoint_1' on connection 'primary' finished while savepoint 'voltis_savepoint_2' inside it was still open"
            );
            expect(harness.texts()).toContain('rollback to savepoint "voltis_savepoint_1"');
            expect(harness.texts()).not.toContain('release savepoint "voltis_savepoint_2"');
            expect(harness.texts()).not.toContain('rollback to savepoint "voltis_savepoint_2"');
            expect(harness.texts().at(-1)).toBe("commit");
        });

        test("the inner scope, finishing after its parent, reports that it was rolled back with it — and sends nothing", async () => {
            const harness = buildHarness();
            let innerScope: Promise<unknown> = Promise.resolve();

            await harness.connection.transaction(async (transaction) =>
            {
                await failureOf(transaction.savepoint(async () =>
                {
                    innerScope = failureOf(transaction.savepoint(async () =>
                    {
                        await pause(10);
                    }));
                    await pause(1);
                }));

                const innerFailure = await innerScope;
                const conflictError = expectConflict(innerFailure, SavepointScopeConflict.ChildScopeOpen);

                expect(conflictError.message).toContain(
                    "Savepoint 'voltis_savepoint_2' on connection 'primary' was still open when the scope around it finished"
                );
            });

            expect(harness.texts().filter((text) => text.includes("voltis_savepoint_2"))).toEqual(['savepoint "voltis_savepoint_2"']);
        });

        test("a statement the inner scope issues while the outer is already rolling back is refused — the inner was abandoned before the rollback began", async () => {
            // The window between the outer's ROLLBACK TO and its RELEASE:
            // a statement let through there would run after the inner
            // savepoint was destroyed, land in the outer transaction and
            // outlive both scopes. The barrier opens while the outer's
            // ROLLBACK TO is executing, so the inner's insert is issued
            // exactly inside that window.
            const outerRollbackRunning = barrier();
            const harness = buildHarness((fakeConnection) =>
            {
                fakeConnection.scriptComputedResultFor('rollback to savepoint "voltis_savepoint_1"', () =>
                {
                    outerRollbackRunning.open();

                    return { rows: [], affectedCount: null };
                });
            });
            let innerScope: Promise<unknown> = Promise.resolve();
            let innerInsertFailure: unknown = null;

            await harness.connection.transaction(async (transaction) =>
            {
                const outerFailure = await failureOf(transaction.savepoint(async () =>
                {
                    innerScope = failureOf(transaction.savepoint(async () =>
                    {
                        await outerRollbackRunning.reached;
                        innerInsertFailure = await failureOf(transaction.insert("inner insert during the outer's rollback"));
                    }));
                    await pause(1);
                }));

                expectConflict(outerFailure, SavepointScopeConflict.ChildScopeOpen);
                await innerScope;
            });

            expectConflict(innerInsertFailure, SavepointScopeConflict.ScopeEnded);
            expect(harness.texts()).not.toContain("inner insert during the outer's rollback");
        });

        test("the abandoned inner scope's later statement is refused, so its work never lands outside its savepoint", async () => {
            const harness = buildHarness();
            let innerScope: Promise<unknown> = Promise.resolve();

            await harness.connection.transaction(async (transaction) =>
            {
                await failureOf(transaction.savepoint(async () =>
                {
                    innerScope = failureOf(transaction.savepoint(async () =>
                    {
                        await pause(10);
                        await transaction.insert("late insert from the abandoned scope");
                    }));
                    await pause(1);
                }));

                const conflictError = expectConflict(await innerScope, SavepointScopeConflict.ScopeEnded);

                expect(conflictError.message).toContain("which has already been rolled back with the scope around it");
            });

            expect(harness.texts()).not.toContain("late insert from the abandoned scope");
        });

        test("the abandoned inner scope cannot register a hook or a rollback listener afterwards — the rollback around it has already settled them", async () => {
            // Accepted, the afterCommit hook would fire at the
            // transaction's COMMIT for work the outer scope's rollback
            // undid, and neither the afterRollback hook nor the listener
            // would ever see that rollback, which has already run.
            const harness = buildHarness();
            const events: string[] = [];
            const refusals: SavepointScopeConflictError[] = [];
            let innerScope: Promise<unknown> = Promise.resolve();

            await harness.connection.transaction(async (transaction) =>
            {
                await failureOf(transaction.savepoint(async () =>
                {
                    innerScope = failureOf(transaction.savepoint(async () =>
                    {
                        await pause(10);
                        refusals.push(
                            FailureCapture.thrown(() => transaction.afterCommit(() =>
                            {
                                events.push("abandoned afterCommit");
                            }), SavepointScopeConflictError),
                            FailureCapture.thrown(() => transaction.afterRollback(() =>
                            {
                                events.push("abandoned afterRollback");
                            }), SavepointScopeConflictError),
                            FailureCapture.thrown(() => activeSession().registerRollbackListener(() =>
                            {
                                events.push("abandoned undo");
                            }), SavepointScopeConflictError)
                        );
                    }));
                    await pause(1);
                }));

                expectConflict(await innerScope, SavepointScopeConflict.ChildScopeOpen);
            });

            expect(refusals.map((refusal) => [refusal.conflict, refusal.message.split(" on connection 'primary'")[0]])).toEqual([
                [SavepointScopeConflict.ScopeEnded, "A hook was registered"],
                [SavepointScopeConflict.ScopeEnded, "A hook was registered"],
                [SavepointScopeConflict.ScopeEnded, "A rollback listener was registered"],
            ]);

            for (const refusal of refusals)
            {
                expect(refusal.message).toContain("from savepoint 'voltis_savepoint_2', which has already been rolled back with the scope around it");
            }

            expect(events).toEqual([]);
            expect(harness.texts().at(-1)).toBe("commit");
        });
    });

    describe("committing with a scope still open", () => {
        test("a callback that returns with a scope open rolls back instead of committing, reporting scope-open-at-commit", async () => {
            // COMMIT would have kept the scope's unfinished work, and
            // the scope's own exit would then have hit a settled session.
            const harness = buildHarness();
            let openScope: Promise<unknown> = Promise.resolve();

            const failure = await failureOf(harness.connection.transaction(async (transaction) =>
            {
                openScope = failureOf(transaction.savepoint(async () =>
                {
                    await pause(10);
                    await transaction.insert("insert after the callback returned");
                }));
                await pause(1);
            }));

            const conflictError = expectConflict(failure, SavepointScopeConflict.ScopeOpenAtCommit);

            expect(conflictError.message).toContain("was asked to commit while savepoint 'voltis_savepoint_1' was still open, so it rolled back instead");
            expect(harness.texts()).not.toContain("commit");
            expect(harness.texts().at(-1)).toBe("rollback");
            expect(await openScope).toBeInstanceOf(TransactionSettledError);
        });

        test("a manual commit() with a scope open is refused without settling — once the scope finishes, the commit goes through", async () => {
            const harness = buildHarness();
            const manualTransaction = await harness.connection.beginTransaction();
            const openScope = manualTransaction.savepoint(async () =>
            {
                await pause(5);
                await manualTransaction.insert("insert inside the scope");
            });

            const refusal = await failureOf(manualTransaction.commit());

            const conflictError = expectConflict(refusal, SavepointScopeConflict.ScopeOpenAtCommit);

            expect(conflictError.message).toContain("commit() on connection 'primary' was refused while savepoint 'voltis_savepoint_1' was still open");
            expect(manualTransaction.isSettled).toBe(false);

            await openScope;
            await manualTransaction.commit();

            expect(harness.texts().at(-1)).toBe("commit");
        });

        test("a manual rollback() with a scope open is always allowed", async () => {
            const harness = buildHarness();
            const manualTransaction = await harness.connection.beginTransaction();
            const openScope = failureOf(manualTransaction.savepoint(async () =>
            {
                await pause(5);
                await manualTransaction.insert("insert after the rollback");
            }));

            await manualTransaction.rollback();

            expect(harness.texts().at(-1)).toBe("rollback");
            expect(await openScope).toBeInstanceOf(TransactionSettledError);
        });
    });

    describe("work a scope started and did not await", () => {
        test("is refused once the scope has rolled back — nothing a failed scope started outlives it", async () => {
            const harness = buildHarness();
            let straggler: Promise<unknown> = Promise.resolve();

            await harness.connection.transaction(async (transaction) =>
            {
                await failureOf(transaction.savepoint(async () =>
                {
                    straggler = (async () =>
                    {
                        await pause(5);
                        await transaction.insert("straggler from the failed scope");
                    })().then(() => null, (thrown: unknown) => thrown);

                    throw new Error("the scope's own failure");
                }));

                const conflictError = expectConflict(await straggler, SavepointScopeConflict.ScopeEnded);

                expect(conflictError.message).toContain("from savepoint 'voltis_savepoint_1', which has already rolled back");
            });

            expect(harness.texts()).not.toContain("straggler from the failed scope");
            expect(harness.texts().at(-1)).toBe("commit");
        });

        test("cannot register a hook once the scope has rolled back — it would fire for work the rollback undid", async () => {
            // Regression: a failed scope's straggler could still queue an
            // afterCommit hook after the scope's rollback had discarded
            // the rest, and it fired at COMMIT for work that was gone.
            const harness = buildHarness();
            const events: string[] = [];
            let straggler: Promise<unknown> = Promise.resolve();

            await harness.connection.transaction(async (transaction) =>
            {
                await failureOf(transaction.savepoint(async () =>
                {
                    straggler = (async () =>
                    {
                        await pause(5);
                        transaction.afterCommit(() =>
                        {
                            events.push("straggler afterCommit");
                        });
                    })().then(() => null, (thrown: unknown) => thrown);

                    throw new Error("the scope's own failure");
                }));

                expectConflict(await straggler, SavepointScopeConflict.ScopeEnded);
            });

            expect(events).toEqual([]);
        });

        test("cannot register an afterRollback hook once the scope has rolled back either, so the transaction's own rollback never runs it", async () => {
            const harness = buildHarness();
            const events: string[] = [];
            const transactionFailure = new Error("the work after the scope fails");
            let straggler: Promise<unknown> = Promise.resolve();

            const observedFailure = await failureOf(harness.connection.transaction(async (transaction) =>
            {
                await failureOf(transaction.savepoint(async () =>
                {
                    straggler = (async () =>
                    {
                        await pause(5);
                        transaction.afterRollback(() =>
                        {
                            events.push("straggler afterRollback");
                        });
                    })().then(() => null, (thrown: unknown) => thrown);

                    throw new Error("the scope's own failure");
                }));

                const conflictError = expectConflict(await straggler, SavepointScopeConflict.ScopeEnded);

                expect(conflictError.message).toContain("A hook was registered on connection 'primary' from savepoint 'voltis_savepoint_1', which has already rolled back");

                throw transactionFailure;
            }));

            expect(observedFailure).toBe(transactionFailure);
            expect(harness.texts().at(-1)).toBe("rollback");
            expect(events).toEqual([]);
        });

        test("cannot pull a stream for the first time once the scope has rolled back — no cursor opens", async () => {
            const harness = buildHarness(scriptStreamRows);
            let straggler: Promise<unknown> = Promise.resolve();

            await harness.connection.transaction(async (transaction) =>
            {
                await failureOf(transaction.savepoint(async () =>
                {
                    const stream = transaction.from(archive).select(archive.id).stream({ batchSize: 1 });

                    straggler = (async () =>
                    {
                        await pause(5);
                        await stream.next();
                    })().then(() => null, (thrown: unknown) => thrown);

                    throw new Error("the scope's own failure");
                }));

                const conflictError = expectConflict(await straggler, SavepointScopeConflict.ScopeEnded);

                expect(conflictError.message).toContain("A stream was opened on connection 'primary' from savepoint 'voltis_savepoint_1', which has already rolled back");
            });

            expect(harness.openedConnections[0]?.openedCursors).toHaveLength(0);
            expect(harness.texts().at(-1)).toBe("commit");
        });

        test("cannot enter a savepoint scope once the scope has rolled back — and the refused scope claims no savepoint name", async () => {
            const harness = buildHarness();
            let straggler: Promise<unknown> = Promise.resolve();

            await harness.connection.transaction(async (transaction) =>
            {
                await failureOf(transaction.savepoint(async () =>
                {
                    straggler = (async () =>
                    {
                        await pause(5);
                        await transaction.savepoint(async () =>
                        {
                            await transaction.insert("insert in the straggler's own scope");
                        });
                    })().then(() => null, (thrown: unknown) => thrown);

                    throw new Error("the scope's own failure");
                }));

                const conflictError = expectConflict(await straggler, SavepointScopeConflict.ScopeEnded);

                expect(conflictError.message).toContain("A savepoint scope was entered on connection 'primary' from savepoint 'voltis_savepoint_1', which has already rolled back");

                await transaction.savepoint(async () =>
                {
                    await transaction.insert("insert in the next scope");
                });
            });

            expect(textsFromFirstSavepoint(harness)).toEqual([
                'savepoint "voltis_savepoint_1"',
                'rollback to savepoint "voltis_savepoint_1"',
                'release savepoint "voltis_savepoint_1"',
                'savepoint "voltis_savepoint_2"',
                "insert in the next scope",
                'release savepoint "voltis_savepoint_2"',
                "commit",
            ]);
        });

        test("carries on in the scope it returned to once the scope has released", async () => {
            const harness = buildHarness();
            let straggler: Promise<unknown> = Promise.resolve();

            await harness.connection.transaction(async (transaction) =>
            {
                await transaction.savepoint(async () =>
                {
                    straggler = (async () =>
                    {
                        await pause(5);
                        await transaction.insert("straggler from the released scope");
                    })().then(() => null, (thrown: unknown) => thrown);
                });

                expect(await straggler).toBeNull();
            });

            expect(harness.texts()).toContain("straggler from the released scope");
        });
    });

    describe("hooks and rollback listeners follow the scope that registered them", () => {
        test("a sibling's hook and listener, registered while another branch's scope is open, survive that scope's rollback", async () => {
            // Regression: attribution by position once let a rolling
            // back scope claim what a sibling registered after it
            // opened — discarding the sibling's hook, and running its
            // listener although the sibling's work still stood.
            const harness = buildHarness();
            const scopeIsOpen = barrier();
            const events: string[] = [];

            await harness.connection.transaction(async (transaction) =>
            {
                await transaction.insert("sibling work, done before the scope");
                await Promise.all([
                    failureOf(transaction.savepoint(async () =>
                    {
                        scopeIsOpen.open();
                        await pause(5);
                        throw new Error("the scope fails");
                    })),
                    (async () =>
                    {
                        await scopeIsOpen.reached;
                        transaction.afterCommit(() =>
                        {
                            events.push("sibling afterCommit");
                        });
                        activeSession().registerRollbackListener(() =>
                        {
                            events.push("sibling undo");
                        });
                    })(),
                ]);
            });

            expect(events).toEqual(["sibling afterCommit"]);
        });

        test("a scope's rollback discards its own hooks and runs its own listeners, released inner scopes included", async () => {
            const harness = buildHarness();
            const events: string[] = [];

            await harness.connection.transaction(async (transaction) =>
            {
                transaction.afterCommit(() =>
                {
                    events.push("outer afterCommit");
                });

                await failureOf(transaction.savepoint(async () =>
                {
                    transaction.afterCommit(() =>
                    {
                        events.push("scope afterCommit");
                    });
                    await transaction.savepoint(async () =>
                    {
                        activeSession().registerRollbackListener(() =>
                        {
                            events.push("released inner undo");
                        });
                    });
                    throw new Error("the scope fails");
                }));
            });

            expect(events).toEqual(["released inner undo", "outer afterCommit"]);
        });
    });

    // The unit of work flushes a commit inside a transaction as a
    // savepoint scope of its own. A flush runs only its own statements
    // and never waits on work outside it, so work beside it can wait
    // its turn instead of being refused: a commit under Promise.all
    // beside a read must not fail on timing.
    describe("the unit of work's flush makes the work beside it wait", () => {
        test("a sibling's statement while a flush is open waits, then runs after the flush's RELEASE, outside its savepoint", async () => {
            const harness = buildHarness();
            const flushIsOpen = barrier();
            const flushMayFinish = barrier();

            await harness.connection.transaction(async (transaction) =>
            {
                const session = activeSession();

                await Promise.all([
                    session.runner!.runFlushScope(session, async () =>
                    {
                        flushIsOpen.open();
                        await transaction.insert("insert inside the flush");
                        await flushMayFinish.reached;
                    }),
                    (async () =>
                    {
                        await flushIsOpen.reached;

                        const siblingInsert = transaction.insert("insert from the sibling");

                        // Long enough for the sibling to have run, were it
                        // not waiting for the flush.
                        await pause(5);
                        flushMayFinish.open();
                        await withinMilliseconds(siblingInsert, 2_000);
                    })(),
                ]);
            });

            expect(textsFromFirstSavepoint(harness)).toEqual([
                'savepoint "voltis_savepoint_1"',
                "insert inside the flush",
                'release savepoint "voltis_savepoint_1"',
                "insert from the sibling",
                "commit",
            ]);
        });

        test("a flush that rolls back releases the work waiting on it, which then runs in the transaction", async () => {
            const harness = buildHarness();
            const flushIsOpen = barrier();
            const flushMayFinish = barrier();
            let flushFailure: unknown = null;

            await harness.connection.transaction(async (transaction) =>
            {
                const session = activeSession();

                await Promise.all([
                    (async () =>
                    {
                        flushFailure = await failureOf(session.runner!.runFlushScope(session, async () =>
                        {
                            flushIsOpen.open();
                            await transaction.insert("insert inside the flush");
                            await flushMayFinish.reached;
                            throw new Error("the flush fails");
                        }));
                    })(),
                    (async () =>
                    {
                        await flushIsOpen.reached;

                        const siblingInsert = transaction.insert("insert from the sibling");

                        await pause(5);
                        flushMayFinish.open();
                        await withinMilliseconds(siblingInsert, 2_000);
                    })(),
                ]);
            });

            expect((flushFailure as Error).message).toBe("the flush fails");
            expect(textsFromFirstSavepoint(harness)).toEqual([
                'savepoint "voltis_savepoint_1"',
                "insert inside the flush",
                'rollback to savepoint "voltis_savepoint_1"',
                'release savepoint "voltis_savepoint_1"',
                "insert from the sibling",
                "commit",
            ]);
        });

        test("a savepoint scope opened beside a flush waits for it, then opens", async () => {
            const harness = buildHarness();
            const flushIsOpen = barrier();
            const flushMayFinish = barrier();

            await harness.connection.transaction(async (transaction) =>
            {
                const session = activeSession();

                await Promise.all([
                    session.runner!.runFlushScope(session, async () =>
                    {
                        flushIsOpen.open();
                        await flushMayFinish.reached;
                    }),
                    (async () =>
                    {
                        await flushIsOpen.reached;

                        const siblingScope = transaction.savepoint(async () =>
                        {
                            await transaction.insert("insert in the sibling's scope");
                        });

                        await pause(5);
                        flushMayFinish.open();
                        await withinMilliseconds(siblingScope, 2_000);
                    })(),
                ]);
            });

            expect(textsFromFirstSavepoint(harness)).toEqual([
                'savepoint "voltis_savepoint_1"',
                'release savepoint "voltis_savepoint_1"',
                'savepoint "voltis_savepoint_2"',
                "insert in the sibling's scope",
                'release savepoint "voltis_savepoint_2"',
                "commit",
            ]);
        });

        test("statements several branches issue beside a flush run after its RELEASE, in the order they arrived", async () => {
            const harness = buildHarness();
            const flushIsOpen = barrier();
            const flushMayFinish = barrier();
            const secondBranchMayIssue = barrier();
            const thirdBranchMayIssue = barrier();
            const waitingInserts: Promise<number>[] = [];

            await harness.connection.transaction(async (transaction) =>
            {
                const session = activeSession();

                // Each branch issues its insert only once the branch
                // before it has, so the order they arrive in is fixed.
                await Promise.all([
                    session.runner!.runFlushScope(session, async () =>
                    {
                        flushIsOpen.open();
                        await transaction.insert("insert inside the flush");
                        await flushMayFinish.reached;
                    }),
                    (async () =>
                    {
                        await flushIsOpen.reached;
                        waitingInserts.push(transaction.insert("insert from the first branch"));
                        secondBranchMayIssue.open();
                    })(),
                    (async () =>
                    {
                        await secondBranchMayIssue.reached;
                        waitingInserts.push(transaction.insert("insert from the second branch"));
                        thirdBranchMayIssue.open();
                    })(),
                    (async () =>
                    {
                        await thirdBranchMayIssue.reached;
                        waitingInserts.push(transaction.insert("insert from the third branch"));

                        // Long enough for the inserts to have run, were
                        // they not waiting for the flush.
                        await pause(5);
                        flushMayFinish.open();
                    })(),
                ]);

                await withinMilliseconds(Promise.all(waitingInserts), 2_000);
            });

            expect(textsFromFirstSavepoint(harness)).toEqual([
                'savepoint "voltis_savepoint_1"',
                "insert inside the flush",
                'release savepoint "voltis_savepoint_1"',
                "insert from the first branch",
                "insert from the second branch",
                "insert from the third branch",
                "commit",
            ]);
        });

        test("a stream's first pull beside a flush waits for it, and its cursor opens only after the flush's RELEASE", async () => {
            let cursorsOpenAtRelease: number | null = null;
            const harness = buildHarness((fakeConnection) =>
            {
                scriptStreamRows(fakeConnection);
                fakeConnection.scriptComputedResultFor('release savepoint "voltis_savepoint_1"', () =>
                {
                    cursorsOpenAtRelease = fakeConnection.openedCursors.length;

                    return { rows: [], affectedCount: null };
                });
            });
            const flushIsOpen = barrier();
            const flushMayFinish = barrier();

            await harness.connection.transaction(async (transaction) =>
            {
                const session = activeSession();

                await Promise.all([
                    session.runner!.runFlushScope(session, async () =>
                    {
                        flushIsOpen.open();
                        await flushMayFinish.reached;
                    }),
                    (async () =>
                    {
                        await flushIsOpen.reached;

                        const stream = transaction.from(archive).select(archive.id).stream({ batchSize: 1 });
                        const firstPull = stream.next();

                        await pause(5);
                        flushMayFinish.open();

                        expect((await withinMilliseconds(firstPull, 2_000)).value).toEqual({ id: 1 });

                        await stream.close();
                    })(),
                ]);
            });

            expect(cursorsOpenAtRelease as number | null).toBe(0);
            expect(harness.openedConnections[0]?.openedCursors).toHaveLength(1);
            expect(harness.texts().at(-1)).toBe("commit");
        });

        test("work a flush releases meets the transaction as the flush left it — after a failed recovery it is refused as aborted, and never sent", async () => {
            // The wait never rejects: a waiter comes back through the
            // door and meets the rules as they then stand.
            const recoveryFailure = new QueryExecutionError(
                "the savepoint rollback was refused",
                { sqlState: "XX000", sql: "rollback to savepoint", parameterCount: 0 }
            );
            const harness = buildHarness((fakeConnection) => fakeConnection.scriptFailureFor("rollback to savepoint", recoveryFailure));
            const flushIsOpen = barrier();
            const flushMayFinish = barrier();
            let siblingFailure: unknown = null;

            const transactionFailure = await failureOf(harness.connection.transaction(async (transaction) =>
            {
                const session = activeSession();

                await Promise.all([
                    failureOf(session.runner!.runFlushScope(session, async () =>
                    {
                        flushIsOpen.open();
                        await flushMayFinish.reached;
                        throw new Error("the flush fails");
                    })),
                    (async () =>
                    {
                        await flushIsOpen.reached;

                        const siblingInsert = failureOf(transaction.insert("insert from the sibling"));

                        await pause(5);
                        flushMayFinish.open();
                        siblingFailure = await withinMilliseconds(siblingInsert, 2_000);
                    })(),
                ]);
            }));

            expect(siblingFailure).toBeInstanceOf(TransactionAbortedError);
            expect((siblingFailure as TransactionAbortedError).cause).toBe(recoveryFailure);
            expect(transactionFailure).toBeInstanceOf(TransactionAbortedError);
            expect(harness.texts()).not.toContain("insert from the sibling");
            expect(harness.texts().at(-1)).toBe("rollback");
        });

        test("a hook a sibling registers while a flush is open belongs to the sibling, and survives the flush's rollback", async () => {
            const harness = buildHarness();
            const flushIsOpen = barrier();
            const flushMayFinish = barrier();
            const events: string[] = [];

            await harness.connection.transaction(async (transaction) =>
            {
                const session = activeSession();

                await Promise.all([
                    failureOf(session.runner!.runFlushScope(session, async () =>
                    {
                        flushIsOpen.open();
                        await flushMayFinish.reached;
                        throw new Error("the flush fails");
                    })),
                    (async () =>
                    {
                        await flushIsOpen.reached;
                        transaction.afterCommit(() =>
                        {
                            events.push("sibling afterCommit");
                        });
                        flushMayFinish.open();
                    })(),
                ]);
            });

            expect(harness.texts()).toContain('rollback to savepoint "voltis_savepoint_1"');
            expect(events).toEqual(["sibling afterCommit"]);
        });

        test("an empty batch() beside a flush resolves, since a full one would wait rather than be refused", async () => {
            const harness = buildHarness();
            const flushIsOpen = barrier();
            const flushMayFinish = barrier();
            let emptyBatchFailure: unknown = "not yet run";

            await harness.connection.transaction(async () =>
            {
                const session = activeSession();

                await Promise.all([
                    session.runner!.runFlushScope(session, async () =>
                    {
                        flushIsOpen.open();
                        await flushMayFinish.reached;
                    }),
                    (async () =>
                    {
                        await flushIsOpen.reached;
                        emptyBatchFailure = await failureOf(harness.connection.batch([]));
                        flushMayFinish.open();
                    })(),
                ]);
            });

            expect(emptyBatchFailure).toBeNull();
        });

        test("a user scope still refuses the work beside it, where a flush would make it wait", async () => {
            const harness = buildHarness();
            const scopeIsOpen = barrier();
            let siblingFailure: unknown = null;

            await harness.connection.transaction(async (transaction) =>
            {
                await Promise.all([
                    transaction.savepoint(async () =>
                    {
                        scopeIsOpen.open();
                        await pause(5);
                    }),
                    (async () =>
                    {
                        await scopeIsOpen.reached;
                        siblingFailure = await failureOf(transaction.insert("insert from the sibling"));
                    })(),
                ]);
            });

            expectConflict(siblingFailure, SavepointScopeConflict.OutsideOpenScope);
        });
    });

    // A commit inside a user savepoint flushes as a scope nested in it.
    // The flush makes the work beside it wait, and once it ends that
    // work meets the user scope's own rule.
    describe("a flush inside a user savepoint", () => {
        test("nests its savepoint in the user scope's, and the user scope's own work beside it waits, then runs inside the user scope", async () => {
            const harness = buildHarness();
            const flushIsOpen = barrier();
            const flushMayFinish = barrier();

            await harness.connection.transaction(async (transaction) =>
            {
                const session = activeSession();

                await transaction.savepoint(async () =>
                {
                    await Promise.all([
                        session.runner!.runFlushScope(session, async () =>
                        {
                            flushIsOpen.open();
                            await transaction.insert("insert inside the flush");
                            await flushMayFinish.reached;
                        }),
                        (async () =>
                        {
                            await flushIsOpen.reached;

                            const userScopeInsert = transaction.insert("insert from the user scope");

                            await pause(5);
                            flushMayFinish.open();
                            await withinMilliseconds(userScopeInsert, 2_000);
                        })(),
                    ]);
                });
            });

            expect(textsFromFirstSavepoint(harness)).toEqual([
                'savepoint "voltis_savepoint_1"',
                'savepoint "voltis_savepoint_2"',
                "insert inside the flush",
                'release savepoint "voltis_savepoint_2"',
                "insert from the user scope",
                'release savepoint "voltis_savepoint_1"',
                "commit",
            ]);
        });

        test("makes work from outside the user scope wait as well — and once the flush ends, the user scope, still open, refuses it", async () => {
            const harness = buildHarness();
            const flushIsOpen = barrier();
            const flushMayFinish = barrier();
            const userScopeMayFinish = barrier();
            let isFlushAllowedToFinish = false;
            let wasRefusedAfterTheFlush: boolean | null = null;
            let outsideFailure: unknown = null;

            await harness.connection.transaction(async (transaction) =>
            {
                const session = activeSession();

                await Promise.all([
                    transaction.savepoint(async () =>
                    {
                        await session.runner!.runFlushScope(session, async () =>
                        {
                            flushIsOpen.open();
                            await flushMayFinish.reached;
                        });
                        await userScopeMayFinish.reached;
                    }),
                    (async () =>
                    {
                        await flushIsOpen.reached;

                        const outsideInsert = failureOf(transaction.insert("insert from outside the user scope")).then((failure) =>
                        {
                            wasRefusedAfterTheFlush = isFlushAllowedToFinish;

                            return failure;
                        });

                        await pause(5);
                        isFlushAllowedToFinish = true;
                        flushMayFinish.open();
                        outsideFailure = await withinMilliseconds(outsideInsert, 2_000);
                        userScopeMayFinish.open();
                    })(),
                ]);
            });

            const conflictError = expectConflict(outsideFailure, SavepointScopeConflict.OutsideOpenScope);

            expect(wasRefusedAfterTheFlush as boolean | null).toBe(true);
            expect(conflictError.message).toContain("from outside the open savepoint scope (savepoint 'voltis_savepoint_1')");
            expect(harness.texts()).not.toContain("insert from outside the user scope");
            expect(harness.texts().at(-1)).toBe("commit");
        });
    });

    describe("separate top-level transactions", () => {
        test("may run under Promise.all: each holds a connection of its own, and a scope open in one never refuses the other's work", async () => {
            // Each ambient insert finds its own transaction's session.
            // Had the second found the first's, that session's open
            // scope would have refused it; had the first found the
            // second's, its insert would have run neither in its own
            // scope nor on its own connection.
            const harness = buildHarness();
            const scopeIsOpen = barrier();
            const otherHasWritten = barrier();

            await Promise.all([
                harness.connection.transaction(async (transaction) =>
                {
                    await transaction.savepoint(async () =>
                    {
                        scopeIsOpen.open();
                        await withinMilliseconds(otherHasWritten.reached, 2_000);
                        await harness.connection.insert("ambient insert in the first transaction's scope");
                    });
                }),
                harness.connection.transaction(async (transaction) =>
                {
                    await scopeIsOpen.reached;
                    await transaction.insert("insert through the second transaction's handle");
                    await harness.connection.insert("ambient insert in the second transaction");
                    otherHasWritten.open();
                }),
            ]);

            expect(harness.openedConnections.map((fakeConnection) => fakeConnection.executedStatements.map((statement) => statement.text))).toEqual([
                [
                    "begin",
                    'savepoint "voltis_savepoint_1"',
                    "ambient insert in the first transaction's scope",
                    'release savepoint "voltis_savepoint_1"',
                    "commit",
                ],
                ["begin", "insert through the second transaction's handle", "ambient insert in the second transaction", "commit"],
            ]);
        });
    });
});
