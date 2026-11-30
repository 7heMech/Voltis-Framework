import { afterEach, describe, expect, test } from "bun:test";

import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { SerializationFailureError } from "@voltis/modules/Database/Errors/SerializationFailureError";
import { TransactionSettledError } from "@voltis/modules/Database/Errors/TransactionSettledError";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { archive } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";
import type { TransactionHook } from "@voltis/modules/Database/Types/TransactionHook";
import type { TransactionPlacedWork } from "@voltis/modules/Database/Types/TransactionPlacedWork";
import type { TransactionPlacementOutcome } from "@voltis/modules/Database/Types/TransactionPlacementOutcome";

/**
 * `DatabaseManager.transactionPlacementFor()` tells work that must stand
 * or fall with the transactions around it, a queue push, where it can go
 * right now, every answer named. The connection asked about is the one
 * the work can write through, or `null` when it can join no transaction.
 *
 * - `joinable` only when that connection holds the ONLY live transaction,
 *   read-write, with no open stream, so a write there stands or falls
 *   with everything around the call.
 * - `after-commit` for any other live transaction, and for the connection's
 *   own when it is read-only or a stream holds it: the work waits behind
 *   the innermost COMMIT, its hook queued on that session, so a rollback
 *   of the work around the call (the transaction's, a savepoint scope's,
 *   a retried attempt's) drops it, and the work asks again from wherever
 *   the hook runs.
 * - `settled` for work a settled transaction left running, which came too
 *   late to stand or fall with it.
 * - `manual-handle-open` for a `beginTransaction()` handle open anywhere
 *   in the request's live chain, on any connection: a handle is not
 *   ambient, so nothing can tell whether the calling code is part of it.
 * - `none` when no live transaction runs around the call.
 *
 * Every case runs on the fake database, with two connections, `primary`
 * and `archive`.
 */

// The runner narrates on the Database channel, and release() logs the
// manager's shutdown, so a bound logger is a precondition.
ensureTestLoggerBootstrapped();

/** The projection of the stream the open-stream cases pull, scripted with more rows than one pull takes. */
const STREAM_PROJECTION_TEXT = "\"archive\".\"id\" as \"c0\"";

const databasesToRelease: FakeDatabase[] = [];

type PlacementHarness = {
    readonly database: FakeDatabase;
    readonly primary: DatabaseConnection;
    readonly archive: DatabaseConnection;
    placementFor(connectionName: string | null): Promise<TransactionPlacementOutcome>;
};

function buildHarness(): PlacementHarness
{
    const database = FakeDatabase.create({
        extraConnections: {
            archive: { driver: "postgres", host: "archive.internal", database: "archive_db", username: "archive_user" },
        },
        defaultResult: { rows: [], affectedCount: 1, columnNames: [] },
    });

    database.prepareEachConnection((fakeConnection) =>
    {
        fakeConnection.scriptResultFor(STREAM_PROJECTION_TEXT, {
            rows: [{ c0: 1 }, { c0: 2 }, { c0: 3 }],
            affectedCount: 3,
            columnNames: ["c0"],
        });
    });

    databasesToRelease.push(database);

    return {
        database: database,
        primary: database.manager.connection("primary"),
        archive: database.manager.connection("archive"),
        placementFor: async (connectionName) => await database.manager.transactionPlacementFor(connectionName),
    };
}

/**
 * A `joinable` answer in full: the outcome, and the hook that queues what
 * must follow the joined write on the same transaction.
 */
const JOINABLE_ANSWER: TransactionPlacementOutcome = {
    outcome: "joinable",
    queueHook: expect.any(Function) as (hook: TransactionHook, heldWork: TransactionPlacedWork) => void,
};

/** The `queueHook` of an `after-commit` answer; fails naming the answer given otherwise. */
function queueHookOf(placement: TransactionPlacementOutcome): (hook: TransactionHook) => void
{
    if (placement.outcome !== "after-commit")
    {
        throw new Error(`expected the placement to be 'after-commit', but it was '${placement.outcome}'`);
    }

    const queueHook = placement.queueHook;

    return (hook: TransactionHook) => queueHook(hook, "queue push");
}

/** The text of every statement the fake ran on one connection, in order. */
function textsOn(harness: PlacementHarness, connectionName: string): readonly string[]
{
    return harness.database.statements({ connectionName: connectionName }).map((statement) => statement.text);
}

function serialisationFailure(): SerializationFailureError
{
    return new SerializationFailureError("could not serialize access", { sqlState: "40001", sql: "insert", parameterCount: 0 });
}

/**
 * Runs `work` while a `beginTransaction()` handle is open on `archive`, and
 * rolls the handle back afterwards, whether `work` returns or throws.
 */
async function whileHandleOpenOnArchive<ResultType>(harness: PlacementHarness, work: () => Promise<ResultType>): Promise<ResultType>
{
    const handle = await harness.archive.beginTransaction();

    try
    {
        return await work();
    }
    finally
    {
        await handle.rollback();
    }
}

/**
 * Holds every COMMIT once it is sent, before the fake answers it, as a
 * server holds one: `sent` resolves when the first COMMIT arrives, and
 * `answer()` lets it through.
 */
function holdEachCommit(harness: PlacementHarness): { readonly sent: Promise<void>; answer(): void }
{
    const commitSent = Promise.withResolvers<void>();
    const commitAnswered = Promise.withResolvers<void>();

    harness.database.prepareEachConnection((fakeConnection) =>
    {
        fakeConnection.scriptHold((statement) =>
        {
            if (statement.text !== "commit")
            {
                return null;
            }

            commitSent.resolve();

            return commitAnswered.promise;
        });
    });

    return {
        sent: commitSent.promise,
        answer: function(): void
        {
            commitAnswered.resolve();
        },
    };
}

afterEach(async () =>
{
    for (const database of databasesToRelease.splice(0))
    {
        await database.release();
    }
});

describe("none: no live transaction runs around the calling code", () =>
{
    test.each([["primary"], ["archive"], [null]])("outside every request scope and transaction, asking about %p answers none", async (connectionName) =>
    {
        const harness = buildHarness();

        expect(await harness.placementFor(connectionName)).toEqual({ outcome: "none" });
    });

    test("inside a request scope with no transaction open, the answer is none", async () =>
    {
        const harness = buildHarness();

        const placement = await runInTestRequestScope(async () => await harness.placementFor("primary"));

        expect(placement).toEqual({ outcome: "none" });
    });

    test("code that awaited a transaction runs outside it again once it has committed, so the answer is none", async () =>
    {
        const harness = buildHarness();

        const placement = await runInTestRequestScope(async () =>
        {
            await harness.primary.transaction(async (transaction) =>
            {
                await transaction.insert("insert into orders default values");
            });

            return await harness.placementFor("primary");
        });

        expect(placement).toEqual({ outcome: "none" });
    });
});

describe("joinable: the connection asked about holds the only live transaction, read-write, with no open stream", () =>
{
    test("inside a read-write transaction on the connection asked about", async () =>
    {
        const harness = buildHarness();

        const placement = await runInTestRequestScope(async () =>
            await harness.primary.transaction(async () => await harness.placementFor("primary"))
        );

        expect(placement).toEqual(JOINABLE_ANSWER);
    });

    test("an explicit readOnly: false is a read-write transaction, and joinable", async () =>
    {
        const harness = buildHarness();

        const placement = await harness.primary.transaction(async () => await harness.placementFor("primary"), { readOnly: false });

        expect(placement).toEqual(JOINABLE_ANSWER);
    });

    test("inside a savepoint scope, or a nested transaction() on the same connection, which are scopes of the one transaction, so still joinable", async () =>
    {
        const harness = buildHarness();
        const placements: TransactionPlacementOutcome[] = [];

        await harness.primary.transaction(async (transaction) =>
        {
            await transaction.savepoint(async () =>
            {
                placements.push(await harness.placementFor("primary"));
            });

            await harness.primary.transaction(async () =>
            {
                placements.push(await harness.placementFor("primary"));
            });
        });

        expect(placements).toEqual([JOINABLE_ANSWER, JOINABLE_ANSWER]);
        expect(textsOn(harness, "primary").filter((text) => text.startsWith("savepoint "))).toHaveLength(2);
    });

    test("a stream created and never pulled claims no slot, so the transaction is still joinable", async () =>
    {
        const harness = buildHarness();

        const placement = await harness.primary.transaction(async () =>
        {
            harness.primary.from(archive).select(archive.id).stream({ batchSize: 1 });

            return await harness.placementFor("primary");
        });

        expect(placement).toEqual(JOINABLE_ANSWER);
    });

    test("closing an open stream frees the slot, so the transaction is joinable again", async () =>
    {
        const harness = buildHarness();
        const placements: TransactionPlacementOutcome["outcome"][] = [];

        await harness.primary.transaction(async () =>
        {
            const stream = harness.primary.from(archive).select(archive.id).stream({ batchSize: 1 });

            await stream.next();
            placements.push((await harness.placementFor("primary")).outcome);
            await stream.close();
            placements.push((await harness.placementFor("primary")).outcome);
        });

        expect(placements).toEqual(["after-commit", "joinable"]);
    });

});

describe("after-commit: another live transaction runs around the call, or the connection's own cannot take the write", () =>
{
    test.each([
        ["no connection at all", null],
        ["another configured connection", "archive"],
        ["the name in another case", "Primary"],
        ["the name with trailing whitespace", "primary "],
        ["the empty string", ""],
    ])("asking about %s inside a transaction on 'primary' waits for its COMMIT: only the very connection named can join", async (_label, connectionName) =>
    {
        const harness = buildHarness();

        const placement = await harness.primary.transaction(async () => await harness.placementFor(connectionName));

        expect(placement.outcome).toBe("after-commit");
    });

    test("a read-only transaction cannot take the write, so the work waits for it", async () =>
    {
        const harness = buildHarness();

        const placement = await harness.primary.transaction(async () => await harness.placementFor("primary"), { readOnly: true });

        expect(placement.outcome).toBe("after-commit");
        expect(textsOn(harness, "primary")[0]).toBe("begin read only");
    });

    test("an open stream holds the session's one slot, so a write could not run beside it, and the work waits", async () =>
    {
        const harness = buildHarness();

        const placement = await harness.primary.transaction(async () =>
        {
            const stream = harness.primary.from(archive).select(archive.id).stream({ batchSize: 1 });

            await stream.next();

            const placementBesideStream = await harness.placementFor("primary");

            await stream.close();

            return placementBesideStream;
        });

        expect(placement.outcome).toBe("after-commit");
    });

    test.each([
        ["'primary' around 'archive'", "primary", "archive"],
        ["'archive' around 'primary'", "archive", "primary"],
    ])("with two live transactions, %s, neither connection joins, the innermost's included", async (_label, outerName, innerName) =>
    {
        const harness = buildHarness();
        const outer = outerName === "primary" ? harness.primary : harness.archive;
        const inner = innerName === "primary" ? harness.primary : harness.archive;

        const placements = await outer.transaction(async () =>
            await inner.transaction(async () => [
                (await harness.placementFor(innerName)).outcome,
                (await harness.placementFor(outerName)).outcome,
            ])
        );

        expect(placements).toEqual(["after-commit", "after-commit"]);
    });

    test("the hook runs once the COMMIT stands, never before it, and before the transaction call returns", async () =>
    {
        const harness = buildHarness();
        const observed: string[] = [];

        await harness.primary.transaction(async (transaction) =>
        {
            queueHookOf(await harness.placementFor(null))(() =>
            {
                observed.push(`hook ran after: ${textsOn(harness, "primary").at(-1)}`);
            });

            await transaction.insert("insert into orders default values");
            observed.push("callback returned");
        });

        observed.push("transaction returned");

        expect(observed).toEqual(["callback returned", "hook ran after: commit", "transaction returned"]);
    });

    test("a rollback drops the hook with the transaction", async () =>
    {
        const harness = buildHarness();
        const hookRuns: string[] = [];

        await FailureCapture.rejection(async () => await harness.primary.transaction(async () =>
        {
            queueHookOf(await harness.placementFor(null))(() =>
            {
                hookRuns.push("hook");
            });

            throw new Error("the work failed");
        }));

        expect(hookRuns).toEqual([]);
        expect(textsOn(harness, "primary")).toEqual(["begin", "rollback"]);
    });

    test("a savepoint scope's rollback drops a hook queued inside it, and keeps one queued beside it for the COMMIT", async () =>
    {
        const harness = buildHarness();
        const hookRuns: string[] = [];

        await harness.primary.transaction(async (transaction) =>
        {
            queueHookOf(await harness.placementFor(null))(() =>
            {
                hookRuns.push("queued beside the scope");
            });

            await FailureCapture.rejection(async () => await transaction.savepoint(async () =>
            {
                queueHookOf(await harness.placementFor(null))(() =>
                {
                    hookRuns.push("queued inside the scope");
                });

                throw new Error("the scope's work failed");
            }));
        });

        expect(hookRuns).toEqual(["queued beside the scope"]);
        expect(textsOn(harness, "primary")).toContain("rollback to savepoint \"voltis_savepoint_1\"");
    });

    test("a hook queued inside a savepoint scope that released waits for the outermost COMMIT: a release is not durability", async () =>
    {
        const harness = buildHarness();
        const observed: string[] = [];

        await harness.primary.transaction(async (transaction) =>
        {
            await transaction.savepoint(async () =>
            {
                queueHookOf(await harness.placementFor(null))(() =>
                {
                    observed.push("hook");
                });
            });

            observed.push("scope released");
        });

        expect(observed).toEqual(["scope released", "hook"]);
    });

    test("a retried attempt's rollback drops the hook it queued, so only the attempt that commits runs its own", async () =>
    {
        const harness = buildHarness();
        const hookRuns: string[] = [];
        let attemptNumber = 0;

        await harness.primary.transaction(async () =>
        {
            attemptNumber += 1;

            const attemptLabel = `attempt ${attemptNumber}`;

            queueHookOf(await harness.placementFor(null))(() =>
            {
                hookRuns.push(attemptLabel);
            });

            if (attemptNumber === 1)
            {
                throw serialisationFailure();
            }
        }, { retries: 1 });

        expect(attemptNumber).toBe(2);
        expect(hookRuns).toEqual(["attempt 2"]);
    });

    test("the hook is queued on the innermost transaction, and when it runs the outer one is the only live one, so its own connection joins it", async () =>
    {
        const harness = buildHarness();
        const observed: string[] = [];

        await harness.primary.transaction(async () =>
        {
            await harness.archive.transaction(async () =>
            {
                queueHookOf(await harness.placementFor("primary"))(async () =>
                {
                    observed.push(`from the hook, 'primary' is ${(await harness.placementFor("primary")).outcome}`);
                    observed.push(`from the hook, 'archive' is ${(await harness.placementFor("archive")).outcome}`);
                });
            });

            observed.push("archive's transaction returned");
        });

        expect(observed).toEqual([
            "from the hook, 'primary' is joinable",
            "from the hook, 'archive' is after-commit",
            "archive's transaction returned",
        ]);
    });

    test("work for the inner connection of nested transactions waits for the outermost COMMIT, asking again at each", async () =>
    {
        const harness = buildHarness();
        const answers: string[] = [];

        await harness.primary.transaction(async () =>
        {
            await harness.archive.transaction(async () =>
            {
                const innerAnswer = await harness.placementFor("archive");

                answers.push(`inside 'archive': ${innerAnswer.outcome}`);
                queueHookOf(innerAnswer)(async () =>
                {
                    const outerAnswer = await harness.placementFor("archive");

                    answers.push(`at the COMMIT of 'archive': ${outerAnswer.outcome}`);
                    queueHookOf(outerAnswer)(async () =>
                    {
                        answers.push(`at the COMMIT of 'primary': ${(await harness.placementFor("archive")).outcome}`);
                    });
                });
            });
        });

        expect(answers).toEqual([
            "inside 'archive': after-commit",
            "at the COMMIT of 'archive': after-commit",
            "at the COMMIT of 'primary': none",
        ]);
    });

    test("when the outer transaction rolls back after the inner one committed, the work waiting for it is dropped", async () =>
    {
        const harness = buildHarness();
        const answers: string[] = [];

        await FailureCapture.rejection(async () => await harness.primary.transaction(async () =>
        {
            await harness.archive.transaction(async () =>
            {
                queueHookOf(await harness.placementFor("archive"))(async () =>
                {
                    queueHookOf(await harness.placementFor("archive"))(() =>
                    {
                        answers.push("ran after the outer rollback");
                    });
                    answers.push("waiting for 'primary'");
                });
            });

            throw new Error("the outer work failed");
        }));

        expect(answers).toEqual(["waiting for 'primary'"]);
        expect(textsOn(harness, "archive")).toEqual(["begin", "commit"]);
        expect(textsOn(harness, "primary")).toEqual(["begin", "rollback"]);
    });
});

describe("settled: a transaction the calling code was left running by has settled", () =>
{
    test.each(["committed", "rolled back"] as const)("work a transaction that %s left running is answered settled, naming the connection and the outcome", async (settledOutcome) =>
    {
        const harness = buildHarness();
        const transactionReturned = Promise.withResolvers<void>();
        const leftOverWork: Promise<TransactionPlacementOutcome>[] = [];

        const transactionRun = harness.primary.transaction(async () =>
        {
            leftOverWork.push((async () =>
            {
                await transactionReturned.promise;

                return await harness.placementFor("primary");
            })());

            if (settledOutcome === "rolled back")
            {
                throw new Error("the work failed");
            }
        });

        expect(await transactionRun.then(() => "committed", () => "rolled back")).toBe(settledOutcome);

        transactionReturned.resolve();

        expect(await leftOverWork[0]).toEqual({ outcome: "settled", connectionName: "primary", settledOutcome: settledOutcome });
    });

    // Regression: such work's own transaction on another connection was
    // joinable, so its job stood with that one even after the settled one
    // rolled back, while a job that waited for that COMMIT met the settled
    // one when its hook ran, and was dropped there.
    test.each([
        ["on another connection, asking about that connection, which it could otherwise join", "archive", "archive"],
        ["on another connection, asking about the settled one's, which would otherwise wait for its COMMIT", "archive", "primary"],
        ["on the same connection, whose new session takes the settled one's place in the map", "primary", "primary"],
    ] as const)("work a transaction left running is answered settled inside a transaction of its own %s", async (_, ownConnection, askedAbout) =>
    {
        const harness = buildHarness();
        const primaryReturned = Promise.withResolvers<void>();
        const leftOverWork: Promise<TransactionPlacementOutcome>[] = [];

        await expect(harness.primary.transaction(async () =>
        {
            leftOverWork.push((async () =>
            {
                await primaryReturned.promise;

                const ownTransaction = ownConnection === "primary" ? harness.primary : harness.archive;

                return await ownTransaction.transaction(async () => await harness.placementFor(askedAbout));
            })());

            throw new Error("the work failed");
        })).rejects.toThrow("the work failed");

        primaryReturned.resolve();

        expect(await leftOverWork[0]).toEqual({ outcome: "settled", connectionName: "primary", settledOutcome: "rolled back" });
    });

    test("a transaction whose COMMIT is still in flight has already settled: settlement starts before the server answers", async () =>
    {
        const harness = buildHarness();
        const commit = holdEachCommit(harness);
        const leftOverWork: Promise<TransactionPlacementOutcome>[] = [];

        const transactionRun = harness.primary.transaction(async () =>
        {
            leftOverWork.push((async () =>
            {
                await commit.sent;

                return await harness.placementFor("primary");
            })());
        });

        await commit.sent;

        const placement = await leftOverWork[0];

        commit.answer();
        await transactionRun;

        expect(placement).toEqual({ outcome: "settled", connectionName: "primary", settledOutcome: "committed" });
    });

    test("work an inner transaction left running is answered settled while the outer one is still live: the innermost one entered decides", async () =>
    {
        const harness = buildHarness();
        const archiveReturned = Promise.withResolvers<void>();
        const leftOverWork: Promise<TransactionPlacementOutcome>[] = [];

        const placement = await harness.primary.transaction(async () =>
        {
            await harness.archive.transaction(async () =>
            {
                leftOverWork.push((async () =>
                {
                    await archiveReturned.promise;

                    return await harness.placementFor("primary");
                })());
            });

            archiveReturned.resolve();

            return await leftOverWork[0];
        });

        expect(placement).toEqual({ outcome: "settled", connectionName: "archive", settledOutcome: "committed" });
    });

    test("a hook kept from an after-commit answer and queued once that transaction has settled is refused as a late queue push", async () =>
    {
        const harness = buildHarness();
        const keptQueueHooks: ((hook: TransactionHook) => void)[] = [];
        const hookRuns: string[] = [];

        await harness.primary.transaction(async () =>
        {
            keptQueueHooks.push(queueHookOf(await harness.placementFor(null)));
        });

        const refusal = FailureCapture.thrown(() => keptQueueHooks[0]?.(() =>
        {
            hookRuns.push("hook");
        }), TransactionSettledError);

        expect(refusal).toMatchObject({ connectionName: "primary", settledOutcome: "committed", work: "queue push" });
        expect(refusal.message).toContain("A job was queued by work the transaction on connection 'primary' started and did not await");
        expect(hookRuns).toEqual([]);
    });
});

describe("manual-handle-open: a beginTransaction() handle is open somewhere in the request's live chain", () =>
{
    test.each([["primary"], ["archive"], [null]])("a handle open on 'archive' is seen whichever connection is asked about: %p", async (connectionName) =>
    {
        const harness = buildHarness();

        const placement = await runInTestRequestScope(async () =>
            await whileHandleOpenOnArchive(harness, async () => await harness.placementFor(connectionName))
        );

        expect(placement).toEqual({ outcome: "manual-handle-open" });
    });

    test("an open handle is named ahead of a transaction the call could otherwise join", async () =>
    {
        const harness = buildHarness();

        const placement = await runInTestRequestScope(async () =>
            await whileHandleOpenOnArchive(harness, async () =>
                await harness.primary.transaction(async () => await harness.placementFor("primary"))
            )
        );

        expect(placement).toEqual({ outcome: "manual-handle-open" });
    });

    test("a handle its caller opened is seen from the frame of a command the caller runs in-process", async () =>
    {
        const harness = buildHarness();

        const placement = await runInTestRequestScope(async () =>
            await whileHandleOpenOnArchive(harness, async () =>
                await runInTestRequestScope(
                    async () => await harness.placementFor("primary"),
                    { parentFrame: RequestScope.requireFrame() }
                )
            )
        );

        expect(placement).toEqual({ outcome: "manual-handle-open" });
    });

    test("a handle a command run in-process opened in its own frame is seen there, beneath its caller's frame", async () =>
    {
        const harness = buildHarness();

        const placement = await runInTestRequestScope(async () =>
            await runInTestRequestScope(
                async () => await whileHandleOpenOnArchive(harness, async () => await harness.placementFor("primary")),
                { parentFrame: RequestScope.requireFrame() }
            )
        );

        expect(placement).toEqual({ outcome: "manual-handle-open" });
    });

    test.each([["committed"], ["rolled back"]])("a handle once %s no longer counts", async (settlement) =>
    {
        const harness = buildHarness();

        const placement = await runInTestRequestScope(async () =>
        {
            const handle = await harness.archive.beginTransaction();

            if (settlement === "committed")
            {
                await handle.commit();
            }
            else
            {
                await handle.rollback();
            }

            return await harness.placementFor("primary");
        });

        expect(placement).toEqual({ outcome: "none" });
    });

    test("a handle whose COMMIT is still in flight has begun to settle, and no longer counts", async () =>
    {
        const harness = buildHarness();
        const commit = holdEachCommit(harness);

        const placement = await runInTestRequestScope(async () =>
        {
            const handle = await harness.archive.beginTransaction();
            const commitRun = handle.commit();

            await commit.sent;

            const placementDuringCommit = await harness.placementFor("primary");

            commit.answer();
            await commitRun;

            return placementDuringCommit;
        });

        expect(placement).toEqual({ outcome: "none" });
    });

    test("a handle open in another request is not seen: only this request's own frames are searched", async () =>
    {
        const harness = buildHarness();

        // The inner frame names no parent, so it is a request of its own,
        // as work run through runInScope() is.
        const placement = await runInTestRequestScope(async () =>
            await whileHandleOpenOnArchive(harness, async () =>
                await runInTestRequestScope(async () => await harness.placementFor("primary"))
            )
        );

        expect(placement).toEqual({ outcome: "none" });
    });

    test("outside any request scope a handle is tracked by no request, so it cannot be seen and the answer is none", async () =>
    {
        const harness = buildHarness();

        const placement = await whileHandleOpenOnArchive(harness, async () => await harness.placementFor("primary"));

        expect(placement).toEqual({ outcome: "none" });
    });
});
