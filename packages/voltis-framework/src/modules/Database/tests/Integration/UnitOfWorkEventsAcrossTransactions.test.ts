import { afterEach, describe, expect, test } from "bun:test";

import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";
import { AfterCommitHookError } from "@voltis/modules/Database/Errors/AfterCommitHookError";
import { CommitSpansConnectionsError } from "@voltis/modules/Database/Errors/CommitSpansConnectionsError";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { SerializationFailureError } from "@voltis/modules/Database/Errors/SerializationFailureError";
import { AggregateRepository } from "@voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { DomainEventNotReleasedError } from "@voltis/modules/Domain/Errors/DomainEventNotReleasedError";
import { Events } from "@voltis/modules/Events/Events";
import { resetGlobalEventDispatcher } from "@voltis/modules/Events/Internal/GlobalEventDispatcherAccessor";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { AuditNoteRepository, Basket, BasketRenamed, BasketRepository } from "@voltis/modules/Testing/Internal/Events/DomainEventTestModel";
import { EventRecorder } from "@voltis/modules/Testing/Internal/Events/EventRecorder";
import { TestEventDispatcher } from "@voltis/modules/Testing/Internal/Events/TestEventDispatcher";
import { errorsCapturedBy, installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { DomainEvent } from "@voltis/modules/Domain/DomainEvent";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import type { FakeOrmDatabaseOptions } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * A commit's events when the transactions around it are not one: nested
 * inside each other, open on two connections at once, or retried. A
 * rollback takes back what was queued in the work it undoes, at any
 * depth; a flush's events belong to the transaction on the connection it
 * wrote through, whichever is innermost; and a failure after a COMMIT
 * never runs a transaction again, whatever the failure's class says, since
 * its writes have stood.
 */

class NoticeEvent extends ApplicationEvent
{
    public constructor(public readonly label: string)
    {
        super();
    }
}

class DemandedRollback extends Error {}

const archivedBaskets = table("archived_baskets", { id: idPrimaryKey(), label: text() }, { connection: "archive" });

class ArchivedBasketRepository extends AggregateRepository<typeof archivedBaskets, Basket>
{
    protected readonly table = archivedBaskets;

    protected toDomain(row: { readonly id: number; readonly label: string }): Basket
    {
        return Basket.reconstitute(row.id, row.label, []);
    }

    protected toRow(basket: Basket): { readonly label: string }
    {
        return { label: basket.getLabel() };
    }
}

const WITH_ARCHIVE_CONNECTION: FakeOrmDatabaseOptions = {
    extraConnections: { archive: { driver: "postgres", host: "archive.internal", database: "archive_db", username: "app_user" } },
};

type BoundWorld = {
    readonly database: FakeOrmDatabase;
    readonly recorder: EventRecorder;
    readonly transport: CapturingTransport;
};

const boundDatabases: FakeOrmDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

/**
 * A fake holding baskets 1 and 2, and archived basket 7, whose listeners
 * note each rename with the id it was stamped with, and each notice, on
 * the recorder's timeline; `registerMoreListeners` adds listeners after
 * them.
 */
function bindWorld(options: FakeOrmDatabaseOptions = {}, registerMoreListeners?: (events: EventRegistrar, recorder: EventRecorder) => void): BoundWorld
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    const recorder = new EventRecorder();
    const database = FakeOrmDatabase.bind({
        ...options,
        registerListeners: (events) =>
        {
            events.listen(BasketRenamed, (event) =>
            {
                recorder.note(`renamed ${event.label} on ${String(event.getAggregateId())}`);
            });
            events.listen(NoticeEvent, (event) =>
            {
                recorder.note(`notice ${event.label}`);
            });
            registerMoreListeners?.(events, recorder);
        },
    })
        .hold("baskets", [{ id: 1, label: "weekly", deleted_at: null }, { id: 2, label: "spare", deleted_at: null }])
        .hold("archived_baskets", [{ id: 7, label: "old" }])
        .hold("basket_items", [])
        .hold("audit_notes", []);

    boundDatabases.push(database);

    return { database: database, recorder: recorder, transport: transport };
}

/** The engine of the world the running case bound, for a listener registered before it exists. */
function engineOfTheBoundWorld(): FakeOrmDatabase["engine"]
{
    return boundDatabases.at(-1)!.engine;
}

function serializationFailure(): SerializationFailureError
{
    return new SerializationFailureError("could not serialize access", { sqlState: "40001", sql: "commit", parameterCount: 0 });
}

/** The labels of the events `basket` holds, which takes them. */
function labelsHeldBy(basket: Basket): readonly string[]
{
    return basket.pullDomainEvents().map((event: DomainEvent) => (event as BasketRenamed).label);
}

/** The BEGIN and COMMIT statements the fake has run, in order. */
function transactionStatements(database: FakeOrmDatabase): readonly string[]
{
    return database.statements()
        .map((statement) => statement.text.split(" ")[0]!)
        .filter((firstWord) => firstWord === "begin" || firstWord === "commit");
}

afterEach(async () =>
{
    resetGlobalEventDispatcher();

    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }

    for (const restore of loggerRestorers.splice(0))
    {
        restore();
    }
});

describe("transactions nested inside each other", () => {
    test("a savepoint's rollback takes back its flush's event and that of a nested call released inside it, in order, and the COMMIT delivers each once", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            await database.engine.transactional(async () =>
            {
                basket.rename("outer");
                repository.stage(basket);
                await database.engine.commit();

                await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
                {
                    basket.rename("middle");
                    repository.stage(basket);
                    await database.engine.commit();

                    await database.engine.transactional(async () =>
                    {
                        basket.rename("inner");
                        repository.stage(basket);
                        await database.engine.commit();
                    });

                    throw new DemandedRollback();
                }), DemandedRollback);

                basket.rename("later");
                repository.stage(basket);
                await database.engine.commit();
                recorder.note("the last flush returned");
            });
        });

        // The middle and inner events went back unstamped, ahead of the one
        // recorded since, and the last flush took them with it.
        expect(recorder.timeline()).toEqual([
            "the last flush returned",
            "renamed outer on 1",
            "renamed middle on 1",
            "renamed inner on 1",
            "renamed later on 1",
        ]);
    });

    test("an immediate dispatch runs its listener inside the transaction, so the listener's flush falls with the rollback, and its events are never delivered", async () => {
        const { database, recorder } = bindWorld();
        let basketTheListenerHeld: Basket | null = null;

        Events.bind(TestEventDispatcher.build(database.container, (events) =>
        {
            events.listen(NoticeEvent, async () =>
            {
                const repository = new BasketRepository();
                const basket = await repository.findOrFail(2);

                basketTheListenerHeld = basket;
                basket.rename("by the listener");
                repository.stage(basket);
                await database.engine.commit({ events: [new NoticeEvent("declared by the listener")] });
                recorder.note("the listener's flush returned");
            });
        }));

        await runInTestRequestScope(async () =>
        {
            await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                await Events.dispatch(new NoticeEvent("now"));

                throw new DemandedRollback();
            }), DemandedRollback);

            // The rollback let go of the object first loaded inside it, which
            // keeps its event; reading the row again builds a new one, holding none.
            const basketReadAgain = await new BasketRepository().findOrFail(2);

            expect(basketReadAgain).not.toBe(basketTheListenerHeld);
            expect(labelsHeldBy(basketReadAgain)).toEqual([]);
            expect(labelsHeldBy(basketTheListenerHeld!)).toEqual(["by the listener"]);
        });

        expect(recorder.timeline()).toEqual(["the listener's flush returned"]);
    });

    test("a listener after a COMMIT may declare events on a commit and open a transaction of its own: none of it meets the transaction that settled", async () => {
        const { database, recorder, transport } = bindWorld({ transactions: { afterCommitHookFailure: "throw" } }, (events, timeline) =>
        {
            events.listen(BasketRenamed, async () =>
            {
                await engineOfTheBoundWorld().commit({ events: [new NoticeEvent("nothing to write")] });
                timeline.note("the listener's commit returned");
                await engineOfTheBoundWorld().transactional(async () =>
                {
                    const notes = new AuditNoteRepository();

                    notes.stage(notes.make({ body: "by the listener" }));
                    await engineOfTheBoundWorld().commit({ events: [new NoticeEvent("on the listener's flush")] });
                    timeline.note("the listener's flush returned");
                }, { events: [new NoticeEvent("on the listener's transaction")] });
                timeline.note("the listener's transaction returned");
            });
        });

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            await database.engine.transactional(async () =>
            {
                basket.rename("first");
                repository.stage(basket);
                await database.engine.commit();
            });
        });

        expect(await errorsCapturedBy(transport)).toEqual([]);
        expect(recorder.timeline()).toEqual([
            "renamed first on 1",
            "notice nothing to write",
            "the listener's commit returned",
            "the listener's flush returned",
            "notice on the listener's flush",
            "notice on the listener's transaction",
            "the listener's transaction returned",
        ]);
    });

    test("outside any request scope too: a listener after a COMMIT dispatches at once, and holds for a transaction it opens", async () => {
        const { database, recorder } = bindWorld({ transactions: { afterCommitHookFailure: "throw" } }, (events, timeline) =>
        {
            events.listen(NoticeEvent, async (event) =>
            {
                if (event.label !== "outer")
                {
                    return;
                }

                await engineOfTheBoundWorld().commit({ events: [new NoticeEvent("at once")] });
                timeline.note("the listener's commit returned");
                await engineOfTheBoundWorld().transactional(async () =>
                {
                    await engineOfTheBoundWorld().commit({ events: [new NoticeEvent("held")] });
                    timeline.note("the listener's commit in a transaction returned");
                });
            });
        });

        await database.engine.transactional(async () =>
        {
            await database.engine.commit({ events: [new NoticeEvent("outer")] });
        });

        expect(recorder.timeline()).toEqual([
            "notice outer",
            "notice at once",
            "the listener's commit returned",
            "the listener's commit in a transaction returned",
            "notice held",
        ]);
    });
});

describe("transactions open on two connections", () => {
    test("each flush's event goes at its own connection's COMMIT: the inner's while the outer is open, and the outer's rollback takes back only its own", async () => {
        const { database, recorder } = bindWorld(WITH_ARCHIVE_CONNECTION);

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const archive = new ArchivedBasketRepository();
            const basket = await repository.findOrFail(1);
            const archivedBasket = await archive.findOrFail(7);

            await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                basket.rename("on primary");
                repository.stage(basket);
                await database.engine.commit();

                await database.engine.transactional(async () =>
                {
                    archivedBasket.rename("on archive");
                    archive.stage(archivedBasket);
                    await database.engine.commit();
                    recorder.note("the archive flush returned");
                }, { connection: "archive" });
                recorder.note("the archive transaction settled");

                throw new DemandedRollback();
            }), DemandedRollback);

            expect(labelsHeldBy(basket)).toEqual(["on primary"]);
            expect(labelsHeldBy(archivedBasket)).toEqual([]);
        });

        expect(recorder.timeline()).toEqual([
            "the archive flush returned",
            "renamed on archive on 7",
            "the archive transaction settled",
        ]);
    });

    test("a flush through the outer connection, with the other transaction innermost, waits for the outer's COMMIT, its declared events with it", async () => {
        const { database, recorder } = bindWorld(WITH_ARCHIVE_CONNECTION);

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            await database.engine.transactional(async () =>
            {
                await database.engine.transactional(async () =>
                {
                    basket.rename("on primary");
                    repository.stage(basket);
                    await database.engine.commit({ events: [new NoticeEvent("declared")] });
                }, { connection: "archive" });
                recorder.note("the archive transaction settled");
            });
        });

        expect(recorder.timeline()).toEqual(["the archive transaction settled", "renamed on primary on 1", "notice declared"]);
    });

    test("the same flush falls with the outer connection's rollback, though the innermost transaction committed: nothing is delivered", async () => {
        const { database, recorder } = bindWorld(WITH_ARCHIVE_CONNECTION);

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                await database.engine.transactional(async () =>
                {
                    basket.rename("on primary");
                    repository.stage(basket);
                    await database.engine.commit({ events: [new NoticeEvent("declared")] });
                }, { connection: "archive" });

                throw new DemandedRollback();
            }), DemandedRollback);

            expect(labelsHeldBy(basket)).toEqual(["on primary"]);
        });

        expect(recorder.timeline()).toEqual([]);
    });

    test("a commit that would write through a connection with no transaction, inside another's, is refused before any SQL: its events stay, unstamped, and its function goes uncalled", async () => {
        const { database, recorder } = bindWorld(WITH_ARCHIVE_CONNECTION);
        let functionCalls = 0;

        await runInTestRequestScope(async () =>
        {
            const archive = new ArchivedBasketRepository();
            const archivedBasket = await archive.findOrFail(7);
            const renamed = archivedBasket.rename("on archive");

            await database.engine.transactional(async () =>
            {
                archive.stage(archivedBasket);
                await FailureCapture.rejection(async () => await database.engine.commit({
                    events: () =>
                    {
                        functionCalls += 1;

                        return [];
                    },
                }), CommitSpansConnectionsError);
            });

            expect(database.writeStatements()).toEqual([]);
            expect(() => renamed.getAggregateId()).toThrow(DomainEventNotReleasedError);

            // Once nothing else is open, the same staging stands and releases.
            await database.engine.commit();
        });

        expect(functionCalls).toBe(0);
        expect(recorder.timeline()).toEqual(["renamed on archive on 7"]);
    });

    test("a root with nothing to write, staged inside another connection's transaction, hands its event to that transaction, whose rollback puts it back", async () => {
        const { database, recorder } = bindWorld(WITH_ARCHIVE_CONNECTION);

        await runInTestRequestScope(async () =>
        {
            const archive = new ArchivedBasketRepository();
            const archivedBasket = await archive.findOrFail(7);

            await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                archivedBasket.announceLabel();
                archive.stage(archivedBasket);
                await database.engine.commit();

                throw new DemandedRollback();
            }), DemandedRollback);

            expect(labelsHeldBy(archivedBasket)).toEqual(["old"]);
        });

        expect(recorder.timeline()).toEqual([]);
    });

    test("a listener of the inner COMMIT runs inside the outer transaction, so its flush joins the outer one and falls with it", async () => {
        const { database, recorder } = bindWorld(WITH_ARCHIVE_CONNECTION, (events, timeline) =>
        {
            events.listen(BasketRenamed, async (event) =>
            {
                if (event.label !== "on archive")
                {
                    return;
                }

                const repository = new BasketRepository();
                const basket = await repository.findOrFail(2);

                basket.rename("by the listener");
                repository.stage(basket);
                await engineOfTheBoundWorld().commit({ events: [new NoticeEvent("declared by the listener")] });
                timeline.note("the listener's flush returned");
            });
        });

        await runInTestRequestScope(async () =>
        {
            const archive = new ArchivedBasketRepository();
            const archivedBasket = await archive.findOrFail(7);

            await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                await database.engine.transactional(async () =>
                {
                    archivedBasket.rename("on archive");
                    archive.stage(archivedBasket);
                    await database.engine.commit();
                }, { connection: "archive" });

                throw new DemandedRollback();
            }), DemandedRollback);
        });

        expect(recorder.timeline()).toEqual(["renamed on archive on 7", "the listener's flush returned"]);
        expect(database.statementsOn("primary").map((statement) => statement.text.split(" ")[0])).toContain("rollback");
    });
});

describe("transactions retried", () => {
    test.each([
        ["its COMMIT", "commit"],
        ["its statement", "update"],
    ])("a commit's own transaction retried at %s releases its event and calls its declared function once, behind the attempt that stood", async (_, failingStatement) => {
        const { database, recorder } = bindWorld({ transactions: { defaultRetries: 2 } });
        let functionCalls = 0;

        database.failNextStatementContaining(failingStatement, serializationFailure());

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            basket.addItem(3);
            repository.stage(basket);
            await database.engine.commit({
                events: () =>
                {
                    functionCalls += 1;

                    return [new NoticeEvent("declared")];
                },
            });
        });

        expect(functionCalls).toBe(1);
        expect(transactionStatements(database).at(-1)).toBe("commit");
        expect(transactionStatements(database).filter((statement) => statement === "begin")).toHaveLength(2);
        expect(recorder.timeline()).toEqual(["renamed monthly on 1", "notice declared"]);
    });

    test("a root staged before a retried transaction, flushed in an attempt that rolled back: the write leaves with the attempt, and its event waits on the root for the commit that takes it again", async () => {
        const { database, recorder } = bindWorld();

        database.failNextStatementContaining("commit", serializationFailure());

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            repository.stage(basket);

            await database.engine.transactional(async () =>
            {
                await database.engine.commit();
            }, { retries: 1 });

            expect(database.writeStatements()).toHaveLength(1);
            expect(recorder.timeline()).toEqual([]);

            repository.stage(basket);
            await database.engine.commit();
        });

        expect(database.writeStatements()).toHaveLength(2);
        expect(recorder.timeline()).toEqual(["renamed monthly on 1"]);
    });

    test("a nested call's declared array, used by each attempt, is delivered once, for the attempt that committed", async () => {
        const { database, recorder } = bindWorld();
        const declaredEvents = [new NoticeEvent("used by each attempt")];

        database.failNextStatementContaining("commit", serializationFailure());

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                await database.engine.transactional(async () => undefined, { events: declaredEvents });
            }, { retries: 1 });
        });

        expect(recorder.timeline()).toEqual(["notice used by each attempt"]);
    });

    test("a function on transactional() failing with a serialization failure, inside the transaction, retries it like any failure of the work", async () => {
        const { database, recorder } = bindWorld();
        let attempts = 0;

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                attempts += 1;

                return attempts;
            }, {
                retries: 1,
                events: (attempt) =>
                {
                    if (attempt === 1)
                    {
                        throw serializationFailure();
                    }

                    return [new NoticeEvent(`attempt ${attempt}`)];
                },
            });
        });

        expect(attempts).toBe(2);
        expect(recorder.timeline()).toEqual(["notice attempt 2"]);
    });

    test("a listener failing with a serialization failure after the COMMIT, under log: logged, and the transaction is never run again", async () => {
        const { database, recorder, transport } = bindWorld({}, (events) =>
        {
            events.listen(NoticeEvent, () =>
            {
                throw serializationFailure();
            });
        });
        let attempts = 0;

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                attempts += 1;
            }, { retries: 3, events: [new NoticeEvent("once")] });
        });

        expect(attempts).toBe(1);
        expect(recorder.timeline()).toEqual(["notice once"]);
        expect((await errorsCapturedBy(transport)).map((logged) => (logged.context as { readonly error: string }).error)).toEqual([
            expect.stringContaining("after its commit had stood: SerializationFailureError"),
        ]);
    });

    test.each([
        ["a serialization failure", serializationFailure],
        ["a lost connection", () => new ConnectionLostError("a listener's own database", "the connection dropped")],
    ])("a listener failing with %s after the COMMIT, under throw: the call fails with AfterCommitHookError, and the transaction is never run again", async (_, listenerFailure) => {
        const { database } = bindWorld({ transactions: { afterCommitHookFailure: "throw" } }, (events) =>
        {
            events.listen(BasketRenamed, () =>
            {
                throw listenerFailure();
            });
        });
        let attempts = 0;

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                attempts += 1;
                basket.rename(`attempt ${attempts}`);
                repository.stage(basket);
                await database.engine.commit();
            }, { retries: 3 }), AfterCommitHookError);
        });

        expect(attempts).toBe(1);
        expect(transactionStatements(database)).toEqual(["begin", "commit"]);
    });

    test("a listener failing with a lost connection after a commit's own COMMIT is the listener's failure, never the commit's: nothing is abandoned, and nothing is written again", async () => {
        const { database } = bindWorld({ transactions: { afterCommitHookFailure: "throw", defaultRetries: 2 } }, (events) =>
        {
            events.listen(BasketRenamed, () =>
            {
                throw new ConnectionLostError("a listener's own database", "the connection dropped");
            });
        });

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("stands");
            basket.addItem(1);
            repository.stage(basket);
            await FailureCapture.rejection(async () => await database.engine.commit(), AfterCommitHookError);

            const statementCountOnceItStood = database.statements().length;

            await database.engine.commit();

            expect(database.statements()).toHaveLength(statementCountOnceItStood);
            expect(labelsHeldBy(basket)).toEqual([]);
        });

        expect(transactionStatements(database)).toEqual(["begin", "commit"]);
    });

    test("a declared function failing with a serialization failure after a commit's own COMMIT is logged, and the transaction is never run again", async () => {
        const { database, transport } = bindWorld({ transactions: { defaultRetries: 2 } });

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            basket.addItem(3);
            repository.stage(basket);
            await database.engine.commit({
                events: () =>
                {
                    throw serializationFailure();
                },
            });
        });

        expect(transactionStatements(database)).toEqual(["begin", "commit"]);
        expect(await errorsCapturedBy(transport)).toHaveLength(1);
    });
});

describe("work beside a transaction", () => {
    test("a sibling's commit beside a transaction delivers at once what is its own, and the transaction's rollback takes back only the transaction's", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const inTheTransaction = await repository.findOrFail(1);
            const besideIt = await repository.findOrFail(2);

            besideIt.rename("beside it");
            repository.stage(besideIt);

            const outcomes = await Promise.allSettled([
                database.engine.transactional(async () =>
                {
                    inTheTransaction.rename("in the transaction");
                    repository.stage(inTheTransaction);
                    await database.engine.commit();

                    throw new DemandedRollback();
                }),
                database.engine.commit({ events: [new NoticeEvent("the sibling's")] }),
            ]);

            expect(outcomes.map((outcome) => outcome.status)).toEqual(["rejected", "fulfilled"]);
            expect(labelsHeldBy(inTheTransaction)).toEqual(["in the transaction"]);
        });

        expect(recorder.timeline()).toEqual(["renamed beside it on 2", "notice the sibling's"]);
    });

    test("one event recorded twice on a root is delivered once, and the second release is refused, naming the event", async () => {
        const { database, recorder, transport } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.recordAgain(basket.rename("twice"));
            repository.stage(basket);
            await database.engine.commit();
        });

        expect(recorder.timeline()).toEqual(["renamed twice on 1"]);
        expect((await errorsCapturedBy(transport)).map((logged) => (logged.context as { readonly error: string }).error)).toEqual([
            expect.stringContaining("This BasketRenamed has already been released by a commit"),
        ]);
    });
});
