import { afterEach, describe, expect, test } from "bun:test";

import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { SerializationFailureError } from "@voltis/modules/Database/Errors/SerializationFailureError";
import { StaleEntityError } from "@voltis/modules/Database/Errors/StaleEntityError";
import { TransactionSettledError } from "@voltis/modules/Database/Errors/TransactionSettledError";
import { db } from "@voltis/modules/Database/Helpers/db";
import { UnitOfWorkGateway } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkGateway";
import { DomainEventDispatchError } from "@voltis/modules/Events/Errors/DomainEventDispatchError";
import { FrameworkEventDispatchError } from "@voltis/modules/Events/Errors/FrameworkEventDispatchError";
import { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import { InvalidEventError } from "@voltis/modules/Events/Errors/InvalidEventError";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import {
    Basket,
    BasketCreated,
    BasketRenamed,
    BasketReportedEvent,
    BasketRepository,
} from "@voltis/modules/Testing/Internal/Events/DomainEventTestModel";
import { EventRecorder } from "@voltis/modules/Testing/Internal/Events/EventRecorder";
import { installCapturingLogger, warningsCapturedBy } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { CommitOptions } from "@voltis/modules/Database/Orm/Types/CommitOptions";
import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import type { FakeOrmDatabaseOptions } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * Events declared on `commit({ events })` and on
 * `transactional(work, { events })`, delivered once the commit or the
 * transaction stands: behind the commit's callbacks and its domain
 * events, or behind the hooks the transaction's work queued. A declared
 * array is copied as the commit is planned, and a function is called
 * once the writes stand, in the committing code's frame, where an id the
 * database assigned is set. A rollback drops them; a commit whose
 * outcome is unknown drops them uncalled; a domain event or a non-event
 * in an array is refused before any SQL. Outside any request scope
 * nothing is written: the events wait for the COMMIT of the transaction
 * around the call, as they do inside a request, and outside any
 * transaction are dispatched at once.
 */

/** One of the framework's own events, as a framework module declares it. */
class BasketArchivedByTheFramework extends FrameworkEvent {}

class ReportSentEvent extends ApplicationEvent
{
    public constructor(public readonly reportName: string)
    {
        super();
    }
}

const boundDatabases: FakeOrmDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

type BoundWorld = {
    readonly database: FakeOrmDatabase;
    readonly recorder: EventRecorder;
    readonly transport: CapturingTransport;
};

/** The two ways code outside a request reaches a commit: the engine, and the bases' gateway. */
const OUTSIDE_SCOPE_PATHS: readonly (readonly [string, (database: FakeOrmDatabase, options: CommitOptions) => Promise<void>])[] = [
    ["the engine", async (database, options) => await database.engine.commit(options)],
    ["the bases' gateway", async (_database, options) => await UnitOfWorkGateway.commit(options)],
];

/**
 * A fake holding basket 1 ("weekly"), whose dispatcher's listeners
 * record basket events and reports, each delivery noting the statements
 * the fake had run by then; `registerMoreListeners` adds listeners
 * after the recording ones, and `options` shapes the fake.
 */
function bindWorld(registerMoreListeners?: (events: EventRegistrar) => void, options: FakeOrmDatabaseOptions = {}): BoundWorld
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    let database: FakeOrmDatabase | null = null;
    const recorder = new EventRecorder({ observe: () => `after ${database!.nonReadStatementsByLeadingWords().join(", ") || "nothing"}` });

    database = FakeOrmDatabase.bind({
        ...options,
        registerListeners: (events) =>
        {
            events.listen(BasketCreated, recorder.listenerFor("created"));
            events.listen(BasketRenamed, recorder.listenerFor("renamed"));
            events.listen(BasketReportedEvent, recorder.listenerFor("reported"));
            events.listen(ReportSentEvent, recorder.listenerFor("sent"));
            registerMoreListeners?.(events);
        },
    })
        .hold("baskets", [{ id: 1, label: "weekly", deleted_at: null }])
        .hold("basket_items", []);

    boundDatabases.push(database);

    return { database: database, recorder: recorder, transport: transport };
}

/**
 * Starts `leftRunningWork` inside a transaction that does not await it,
 * settles the transaction as `settledOutcome`, and only then lets the
 * work run, in the scope of a transaction that has ended. Resolves or
 * rejects as the work does.
 */
async function runWorkLeftRunningByTransaction(
    database: FakeOrmDatabase,
    settledOutcome: "committed" | "rolled back",
    leftRunningWork: () => Promise<void>
): Promise<void>
{
    const leftRunning = Promise.withResolvers<void>();
    let work: Promise<void> = Promise.resolve();

    await Promise.allSettled([database.engine.transactional(async () =>
    {
        work = leftRunning.promise.then(leftRunningWork);

        if (settledOutcome === "rolled back")
        {
            throw new RangeError("the work fails");
        }
    })]);

    leftRunning.resolve();
    await work;
}

/** The event counts the lost-commit warnings logged so far report as dropped. */
async function droppedEventCountsLogged(transport: CapturingTransport): Promise<readonly number[]>
{
    return (await warningsCapturedBy(transport))
        .map((warning) => warning.context as { readonly droppedEventCount?: number })
        .filter((context) => context.droppedEventCount !== undefined)
        .map((context) => context.droppedEventCount!);
}

/** The names the reports delivered carry, in order. */
function reportNamesDelivered(recorder: EventRecorder): readonly string[]
{
    return recorder.events()
        .filter((event): event is ReportSentEvent => event instanceof ReportSentEvent)
        .map((event) => event.reportName);
}

/** The basket ids the reports delivered carry, in order. */
function reportedBasketIds(recorder: EventRecorder): readonly number[]
{
    return recorder.events()
        .filter((event): event is BasketReportedEvent => event instanceof BasketReportedEvent)
        .map((event) => event.basketId);
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }

    for (const restore of loggerRestorers.splice(0))
    {
        restore();
    }

});

describe("commit({ events }) delivers its events once the commit stands, in each shape it takes", () => {
    test("a lone INSERT: the declared events follow the domain events, and a function reads the id the database assigned", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const basket = Basket.create("fresh");

            new BasketRepository().stage(basket);
            await database.engine.commit({ events: () => [new BasketReportedEvent(basket.getId())] });
        });

        expect(recorder.deliveries().map((delivery) => [delivery.listenerLabel, delivery.observation])).toEqual([
            ["created", "after insert into baskets"],
            ["reported", "after insert into baskets"],
        ]);
        expect(reportedBasketIds(recorder)).toEqual([101]);
    });

    test("a commit in its own transaction: after its COMMIT", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            basket.addItem(3);
            repository.stage(basket);
            await database.engine.commit({ events: [new BasketReportedEvent(1)] });
        });

        expect(recorder.deliveries().map((delivery) => [delivery.listenerLabel, delivery.observation, delivery.insideOpenTransaction])).toEqual([
            ["renamed", "after begin, insert into basket_items, update baskets set, commit", false],
            ["reported", "after begin, insert into basket_items, update baskets set, commit", false],
        ]);
    });

    test("a flush inside transactional(): held until the outermost COMMIT", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();

            await database.engine.transactional(async () =>
            {
                const basket = await repository.findOrFail(1);

                basket.rename("monthly");
                repository.stage(basket);
                await database.engine.commit({ events: [new BasketReportedEvent(1)] });
                recorder.note("the flush returned");
            });
        });

        expect(recorder.timeline()).toEqual(["the flush returned", "renamed: BasketRenamed", "reported: BasketReportedEvent"]);
        expect(recorder.deliveries().map((delivery) => delivery.insideOpenTransaction)).toEqual([false, false]);
    });

    test("nothing to write, outside a transaction: delivered at once, with no statement sent", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            await database.engine.commit({ events: [new ReportSentEvent("daily")] });
        });

        expect(recorder.deliveries().map((delivery) => [delivery.listenerLabel, delivery.observation])).toEqual([["sent", "after nothing"]]);
    });

    test("nothing to write inside a transaction: held until its COMMIT", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                await database.engine.commit({ events: [new ReportSentEvent("daily")] });
                recorder.note("the commit returned");
            });
        });

        expect(recorder.timeline()).toEqual(["the commit returned", "sent: ReportSentEvent"]);
        expect(recorder.deliveries()[0]!.observation).toBe("after begin, commit");
    });

    test("a declared array is copied as the commit is planned: an event the caller adds while the statement runs is not delivered", async () => {
        const { database, recorder } = bindWorld();
        const declared: DispatchableEvent[] = [new ReportSentEvent("planned")];

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            repository.stage(basket);
            database.whileAnsweringNextStatementContaining("update", () =>
            {
                declared.push(new ReportSentEvent("added later"));
                declared.shift();
            });
            await database.engine.commit({ events: declared });
        });

        expect(recorder.events().filter((event) => event instanceof ReportSentEvent).map((event) => (event as ReportSentEvent).reportName)).toEqual(["planned"]);
    });

    test("a declared function is called once, after the writes stand, in the committing code's frame", async () => {
        const { database, recorder } = bindWorld();
        const calls: { readonly frame: RequestScopeFrame | null; readonly statements: readonly string[] }[] = [];
        let committingFrame: RequestScopeFrame | null = null;

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            committingFrame = RequestScope.currentFrame();
            basket.rename("monthly");
            repository.stage(basket);
            await database.engine.commit({
                events: () =>
                {
                    calls.push({ frame: RequestScope.currentFrame(), statements: database.nonReadStatementsByLeadingWords() });

                    return [new ReportSentEvent("after the write")];
                },
            });
        });

        expect(calls).toHaveLength(1);
        expect(calls[0]!.frame).toBe(committingFrame!);
        expect(calls[0]!.statements).toEqual(["update baskets set"]);
        expect(recorder.timeline()).toEqual(["renamed: BasketRenamed", "sent: ReportSentEvent"]);
    });

    test("a savepoint's rollback drops the events declared on a flush inside it, and the outer COMMIT delivers the rest", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
                {
                    await database.engine.commit({ events: [new ReportSentEvent("rolled back")] });
                    throw new Error("the savepoint rolls back");
                }));

                await database.engine.commit({ events: [new ReportSentEvent("kept")] });
            });
        });

        expect(recorder.events().map((event) => (event as ReportSentEvent).reportName)).toEqual(["kept"]);
    });

    test("a COMMIT sent and lost: a declared array is dropped and counted, and a declared function is never called", async () => {
        const { database, recorder, transport } = bindWorld();
        let functionCalls = 0;

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.addItem(2);
            basket.rename("monthly");
            repository.stage(basket);
            database.failNextStatementContaining("commit", FakeOrmDatabase.lostConnectionFailure());
            await FailureCapture.rejection(
                async () => await database.engine.commit({ events: [new ReportSentEvent("one"), new ReportSentEvent("two")] }),
                ConnectionLostError
            );

            basket.addItem(4);
            repository.stage(basket);
            database.failNextStatementContaining("commit", FakeOrmDatabase.lostConnectionFailure());
            await FailureCapture.rejection(async () => await database.engine.commit({
                events: () =>
                {
                    functionCalls += 1;

                    return [new ReportSentEvent("never")];
                },
            }), ConnectionLostError);
        });

        expect(recorder.deliveries()).toEqual([]);
        expect(functionCalls).toBe(0);
        // The first commit drops its domain event and both declared
        // events; the second has no domain event left and a function,
        // which counts as none.
        expect(await droppedEventCountsLogged(transport)).toEqual([3, 0]);
    });

    test("a commit that fails never calls its declared function and delivers nothing", async () => {
        const { database, recorder } = bindWorld();
        let functionCalls = 0;

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            repository.stage(basket);
            database.answerNoRowsToNextStatementContaining("update");
            await FailureCapture.rejection(async () => await database.engine.commit({
                events: () =>
                {
                    functionCalls += 1;

                    return [new ReportSentEvent("never")];
                },
            }), StaleEntityError);
        });

        expect(functionCalls).toBe(0);
        expect(recorder.deliveries()).toEqual([]);
    });
});

describe("what a commit or a transaction refuses to declare, before any SQL", () => {
    test("commit() refuses a domain event in its array, writing nothing, and the staged write waits for the next commit", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            repository.stage(basket);

            const refusal = await FailureCapture.rejection(
                async () => await database.engine.commit({ events: [new ReportSentEvent("fine"), new BasketRenamed("forged")] }),
                DomainEventDispatchError
            );

            expect(refusal.message).toContain("BasketRenamed");
            expect(database.writeStatements()).toEqual([]);

            await database.engine.commit();
        });

        // The refused commit's array is gone with it; the domain event the
        // basket recorded is released by the commit that wrote it.
        expect(recorder.timeline()).toEqual(["renamed: BasketRenamed"]);
        expect(database.writeStatements()).toHaveLength(1);
    });

    test("commit() refuses something that is not an event, naming what it was", async () => {
        const { database } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const refusal = await FailureCapture.rejection(
                // @ts-expect-error — a string where an event goes, as untyped code could pass one.
                async () => await database.engine.commit({ events: ["UserRegistered"] }),
                InvalidEventError
            );

            expect(refusal.message).toContain("this was a string");
        });

        expect(database.statements()).toEqual([]);
    });

    test("transactional() refuses a domain event in its array before the transaction opens", async () => {
        const { database } = bindWorld();
        let workRan = false;

        await runInTestRequestScope(async () =>
        {
            await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                workRan = true;
            }, { events: [new BasketRenamed("forged")] }), DomainEventDispatchError);
        });

        expect(workRan).toBe(false);
        expect(database.statements()).toEqual([]);
    });

    test("commit() refuses a framework event in its array, among application events, writing nothing and delivering none of them", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            repository.stage(basket);

            const refusal = await FailureCapture.rejection(
                async () => await database.engine.commit({ events: [new ReportSentEvent("fine"), new BasketArchivedByTheFramework()] }),
                FrameworkEventDispatchError
            );

            expect(refusal.eventName).toBe("BasketArchivedByTheFramework");
            expect(database.writeStatements()).toEqual([]);
        });

        expect(recorder.timeline()).toEqual([]);
    });

    test("transactional() refuses a framework event in its array before the transaction opens", async () => {
        const { database } = bindWorld();
        let workRan = false;

        await runInTestRequestScope(async () =>
        {
            await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                workRan = true;
            }, { events: [new BasketArchivedByTheFramework()] }), FrameworkEventDispatchError);
        });

        expect(workRan).toBe(false);
        expect(database.statements()).toEqual([]);
    });

    test("transactional() refuses a domain event its function returns before the COMMIT, rolling the work back", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();

            await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                const basket = await repository.findOrFail(1);

                basket.rename("monthly");
                repository.stage(basket);
                await database.engine.commit();

                return basket.getId();
            }, { events: () => [new BasketRenamed("forged")] }), DomainEventDispatchError);
        });

        expect(database.nonReadStatementsByLeadingWords()).toEqual([
            "begin",
            "savepoint voltis_savepoint_1",
            "update baskets set",
            "release savepoint voltis_savepoint_1",
            "rollback",
        ]);
        expect(recorder.deliveries()).toEqual([]);
    });
});

describe("transactional(work, { events }) delivers its events after the outermost COMMIT", () => {
    test("behind the hooks the work queued and the afterCommit option, and a function receives what the work returned", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                database.engine.afterCommit(() =>
                {
                    recorder.note("callback the work queued");
                });
                await database.engine.commit({ events: [new ReportSentEvent("flush")] });

                return 7;
            }, {
                afterCommit: () =>
                {
                    recorder.note("afterCommit option");
                },
                events: (basketId) => [new BasketReportedEvent(basketId)],
            });
        });

        expect(recorder.timeline()).toEqual([
            "callback the work queued",
            "sent: ReportSentEvent",
            "afterCommit option",
            "reported: BasketReportedEvent",
        ]);
        expect(reportedBasketIds(recorder)).toEqual([7]);
    });

    test("a nested call's events wait for the outermost COMMIT, and a nested call that rolls back drops its own", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                await database.engine.transactional(async () => 1, { events: [new BasketReportedEvent(1)] });
                await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
                {
                    throw new Error("the nested call fails");
                }, { events: [new BasketReportedEvent(2)] }));

                expect(recorder.deliveries()).toEqual([]);

                return 3;
            }, { events: (result) => [new BasketReportedEvent(result)] });
        });

        expect(reportedBasketIds(recorder)).toEqual([1, 3]);
    });

    test("a retried call's function is called for each attempt that returns, and only the committing attempt's events are delivered", async () => {
        const { database, recorder } = bindWorld();
        let attemptCount = 0;

        database.failNextStatementContaining("commit", new SerializationFailureError(
            "could not serialize access",
            { sqlState: "40001", sql: "commit", parameterCount: 0 }
        ));

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                attemptCount += 1;

                return attemptCount;
            }, {
                retries: 1,
                events: (attempt) => [new BasketReportedEvent(attempt)],
            });
        });

        // The first attempt's COMMIT fails with a serialization failure,
        // after its function queued its event; that attempt's hooks go
        // with its rollback.
        expect(attemptCount).toBe(2);
        expect(database.nonReadStatementsByLeadingWords()).toEqual(["begin", "commit", "begin", "commit"]);
        expect(reportedBasketIds(recorder)).toEqual([2]);
    });
});

describe("outside any request scope and any transaction a commit writes nothing, and dispatches its declared events at once, every one checked before any is delivered", () => {
    test.each(OUTSIDE_SCOPE_PATHS)("through %s: an array and a function's list reach the unit of work's listeners, outside any scope, with nothing written", async (_, commitOutsideAnyScope) => {
        const { database, recorder } = bindWorld();

        await commitOutsideAnyScope(database, { events: [new ReportSentEvent("array")] });
        await commitOutsideAnyScope(database, { events: () => [new ReportSentEvent("function")] });

        expect(recorder.events().map((event) => (event as ReportSentEvent).reportName)).toEqual(["array", "function"]);
        expect(recorder.deliveries().map((delivery) => delivery.insideLiveScope)).toEqual([false, false]);
        expect(database.statements()).toEqual([]);
    });

    test.each(OUTSIDE_SCOPE_PATHS)("through %s: a domain event in an array refuses the array before any event is delivered", async (_, commitOutsideAnyScope) => {
        const { database, recorder } = bindWorld();

        const refusal = await FailureCapture.rejection(
            async () => await commitOutsideAnyScope(database, { events: [new ReportSentEvent("first"), new BasketRenamed("forged")] }),
            DomainEventDispatchError
        );

        expect(refusal.message).toContain("BasketRenamed");
        expect(recorder.deliveries()).toEqual([]);
    });

    test.each(OUTSIDE_SCOPE_PATHS)("through %s: a function's list is checked whole as well, so a domain event at its end refuses the list before any event is delivered", async (_, commitOutsideAnyScope) => {
        const { database, recorder } = bindWorld();

        await FailureCapture.rejection(
            async () => await commitOutsideAnyScope(database, { events: () => [new ReportSentEvent("first"), new BasketRenamed("forged")] }),
            DomainEventDispatchError
        );

        expect(recorder.deliveries()).toEqual([]);
    });

    test.each(OUTSIDE_SCOPE_PATHS)("through %s: something that is not an event in a function's list is refused, by its kind, before any event is delivered", async (_, commitOutsideAnyScope) => {
        const { database, recorder } = bindWorld();

        const refusal = await FailureCapture.rejection(
            // @ts-expect-error — a number where an event goes, as untyped code could return one.
            async () => await commitOutsideAnyScope(database, { events: () => [new ReportSentEvent("first"), 42] }),
            InvalidEventError
        );

        expect(refusal.message).toContain("this was a number");
        expect(recorder.deliveries()).toEqual([]);
    });

    test("a listener's failure is rethrown as it is, since no commit stood, and the events after it are not delivered", async () => {
        const { database, recorder } = bindWorld((events) => events.listen(ReportSentEvent, (event) =>
        {
            if (event.reportName === "breaks")
            {
                throw new RangeError("the report store is full");
            }
        }));

        const failure = await FailureCapture.rejection(
            async () => await database.engine.commit({ events: [new ReportSentEvent("fine"), new ReportSentEvent("breaks"), new ReportSentEvent("never")] }),
            RangeError
        );

        expect(failure.message).toBe("the report store is full");
        expect(recorder.events().map((event) => (event as ReportSentEvent).reportName)).toEqual(["fine", "breaks"]);
    });

    test("a declared function that throws propagates as itself, and nothing is delivered", async () => {
        const { database, recorder } = bindWorld();

        const failure = await FailureCapture.rejection(async () => await database.engine.commit({
            events: () =>
            {
                throw new RangeError("the report could not be built");
            },
        }), RangeError);

        expect(failure.message).toBe("the report could not be built");
        expect(recorder.deliveries()).toEqual([]);
    });

    test("once a transaction has settled and the calling code has left it, there is nothing to wait for: delivered before the commit returns", async () => {
        const { database, recorder } = bindWorld();

        await database.engine.transactional(async () => "done");
        await database.engine.commit({ events: [new ReportSentEvent("after the transaction")] });
        recorder.note("the commit returned");

        expect(recorder.timeline()).toEqual(["sent: ReportSentEvent", "the commit returned"]);
    });
});

describe("outside any request scope, inside a transaction, a commit's declared events wait for the COMMIT, as inside a request", () => {
    test.each(OUTSIDE_SCOPE_PATHS)("through %s: an array and a function's list are delivered after the COMMIT, outside any scope, and the commits return first", async (_, commitOutsideAnyScope) => {
        const { database, recorder } = bindWorld();

        await database.engine.transactional(async () =>
        {
            await commitOutsideAnyScope(database, { events: [new ReportSentEvent("array")] });
            await commitOutsideAnyScope(database, { events: () => [new ReportSentEvent("function")] });
            recorder.note("the commits returned");
        });

        expect(recorder.timeline()).toEqual(["the commits returned", "sent: ReportSentEvent", "sent: ReportSentEvent"]);
        expect(reportNamesDelivered(recorder)).toEqual(["array", "function"]);
        expect(recorder.deliveries().map((delivery) => [delivery.observation, delivery.insideOpenTransaction, delivery.frame])).toEqual([
            ["after begin, commit", false, null],
            ["after begin, commit", false, null],
        ]);
    });

    test("a Database-layer transaction holds them as well", async () => {
        const { database, recorder } = bindWorld();

        await db().transaction(async () =>
        {
            await database.engine.commit({ events: [new ReportSentEvent("held")] });
            recorder.note("the commit returned");
        });

        expect(recorder.timeline()).toEqual(["the commit returned", "sent: ReportSentEvent"]);
        expect(recorder.deliveries()[0]!.observation).toBe("after begin, commit");
    });

    test("a commit declaring nothing sends nothing, and queues nothing", async () => {
        const { database, recorder, transport } = bindWorld();

        await database.engine.transactional(async () =>
        {
            await database.engine.commit();
        });

        expect(database.nonReadStatementsByLeadingWords()).toEqual(["begin", "commit"]);
        expect(recorder.deliveries()).toEqual([]);
        expect((await warningsCapturedBy(transport)).map((warning) => warning.message)).toEqual([]);
    });

    test("a rollback drops them with the work: a listener never hears of it", async () => {
        const { database, recorder } = bindWorld();

        const failure = await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
        {
            await database.engine.commit({ events: [new ReportSentEvent("rolled back")] });
            throw new RangeError("the work fails");
        }), RangeError);

        expect(failure.message).toBe("the work fails");
        expect(database.nonReadStatementsByLeadingWords()).toEqual(["begin", "rollback"]);
        expect(recorder.deliveries()).toEqual([]);
    });

    test("a savepoint's rollback drops those declared inside it, and the COMMIT delivers the rest", async () => {
        const { database, recorder } = bindWorld();

        await database.engine.transactional(async () =>
        {
            await database.engine.commit({ events: [new ReportSentEvent("before the savepoint")] });
            await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                await database.engine.commit({ events: [new ReportSentEvent("rolled back")] });
                throw new Error("the savepoint rolls back");
            }));
            await database.engine.commit({ events: [new ReportSentEvent("after the savepoint")] });
        });

        expect(reportNamesDelivered(recorder)).toEqual(["before the savepoint", "after the savepoint"]);
    });

    test("a retried transaction delivers only what its committing attempt declared", async () => {
        const { database, recorder } = bindWorld();
        let attemptCount = 0;

        database.failNextStatementContaining("commit", new SerializationFailureError(
            "could not serialize access",
            { sqlState: "40001", sql: "commit", parameterCount: 0 }
        ));

        await database.engine.transactional(async () =>
        {
            attemptCount += 1;
            await database.engine.commit({ events: [new ReportSentEvent(`attempt ${attemptCount}`)] });
        }, { retries: 1 });

        expect(attemptCount).toBe(2);
        expect(database.nonReadStatementsByLeadingWords()).toEqual(["begin", "commit", "begin", "commit"]);
        expect(reportNamesDelivered(recorder)).toEqual(["attempt 2"]);
    });

    test("a declared array is read at the call: a change the caller makes before the COMMIT is not delivered", async () => {
        const { database, recorder } = bindWorld();
        const declared: DispatchableEvent[] = [new ReportSentEvent("declared")];

        await database.engine.transactional(async () =>
        {
            await database.engine.commit({ events: declared });
            declared.push(new ReportSentEvent("added later"));
            declared.shift();
        });

        expect(reportNamesDelivered(recorder)).toEqual(["declared"]);
    });

    test("a declared function is called once, at the commit, in the transaction, before its COMMIT", async () => {
        const { database, recorder } = bindWorld();
        const statementsAtEachCall: (readonly string[])[] = [];

        await database.engine.transactional(async () =>
        {
            await database.engine.commit({
                events: () =>
                {
                    statementsAtEachCall.push(database.nonReadStatementsByLeadingWords());

                    return [new ReportSentEvent("called")];
                },
            });
        });

        expect(statementsAtEachCall).toEqual([["begin"]]);
        expect(reportNamesDelivered(recorder)).toEqual(["called"]);
    });

    test.each(OUTSIDE_SCOPE_PATHS)("through %s: a domain event in an array is refused at the call, naming it, and rolls back the work that lets it propagate", async (_, commitOutsideAnyScope) => {
        const { database, recorder } = bindWorld();

        const refusal = await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
        {
            await commitOutsideAnyScope(database, { events: [new ReportSentEvent("first"), new BasketRenamed("forged")] });
        }), DomainEventDispatchError);

        expect(refusal.message).toContain("BasketRenamed");
        expect(database.nonReadStatementsByLeadingWords()).toEqual(["begin", "rollback"]);
        expect(recorder.deliveries()).toEqual([]);
    });

    test("something that is not an event in an array is refused at the call, by its kind, and queues nothing for the COMMIT of work that carries on", async () => {
        const { database, recorder } = bindWorld();

        await database.engine.transactional(async () =>
        {
            const refusal = await FailureCapture.rejection(
                // @ts-expect-error — a number where an event goes, as untyped code could pass one.
                async () => await database.engine.commit({ events: [new ReportSentEvent("first"), 42] }),
                InvalidEventError
            );

            expect(refusal.message).toContain("this was a number");
        });

        expect(database.nonReadStatementsByLeadingWords()).toEqual(["begin", "commit"]);
        expect(recorder.deliveries()).toEqual([]);
    });

    test.each(["committed", "rolled back"] as const)("from work a transaction that %s left running: refused with TransactionSettledError, and nothing is delivered", async (settledOutcome) => {
        const { database, recorder } = bindWorld();
        const leftRunning = Promise.withResolvers<void>();
        const stragglerCommits: Promise<void>[] = [];

        await Promise.allSettled([database.engine.transactional(async () =>
        {
            stragglerCommits.push(leftRunning.promise.then(async () =>
            {
                await database.engine.commit({ events: [new ReportSentEvent("too late")] });
            }));

            if (settledOutcome === "rolled back")
            {
                throw new RangeError("the work fails");
            }
        })]);

        leftRunning.resolve();

        const refusal = await FailureCapture.rejection(async () => await stragglerCommits[0], TransactionSettledError);

        expect(refusal.work).toBe("unit-of-work change");
        expect(refusal.settledOutcome).toBe(settledOutcome);
        expect(refusal.connectionName).toBe("primary");
        expect(recorder.deliveries()).toEqual([]);
    });

    test("a commit declaring nothing, from work a settled transaction left running, hands on nothing and is not refused", async () => {
        const { database, recorder } = bindWorld();
        const leftRunning = Promise.withResolvers<void>();
        const stragglerCommits: Promise<void>[] = [];

        await database.engine.transactional(async () =>
        {
            stragglerCommits.push(leftRunning.promise.then(async () =>
            {
                await database.engine.commit();
            }));
        });

        leftRunning.resolve();

        await stragglerCommits[0];

        expect(recorder.deliveries()).toEqual([]);
    });

    test("work a request runs outside its frame through runOutside(): they wait for the request's COMMIT, and are delivered in the request's frame", async () => {
        const { database, recorder } = bindWorld();
        let requestFrame: RequestScopeFrame | null = null;

        await runInTestRequestScope(async () =>
        {
            requestFrame = RequestScope.currentFrame();

            await database.engine.transactional(async () =>
            {
                await RequestScope.runOutside(async () =>
                {
                    await database.engine.commit({ events: [new ReportSentEvent("stepped out")] });
                });
                recorder.note("the commit returned");
            });
        });

        expect(recorder.timeline()).toEqual(["the commit returned", "sent: ReportSentEvent"]);
        expect(recorder.deliveries()[0]!.frame).toBe(requestFrame!);
    });

    test("regression: work a request runs outside its frame declares an event, and the request's transaction rolls back: a listener never hears of it", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                await RequestScope.runOutside(async () =>
                {
                    await database.engine.commit({ events: [new ReportSentEvent("stepped out")] });
                });
                throw new RangeError("the work fails");
            }), RangeError);
        });

        expect(recorder.deliveries()).toEqual([]);
    });

    test("inside transactions on two connections they belong to the innermost, delivered at its COMMIT with the other still open", async () => {
        const { database, recorder } = bindWorld(undefined, {
            extraConnections: { archive: { driver: "postgres", host: "archive.internal", database: "archive_db", username: "app_user" } },
        });

        await database.engine.transactional(async () =>
        {
            await database.engine.transactional(async () =>
            {
                await database.engine.commit({ events: [new ReportSentEvent("on archive")] });
                recorder.note("the commit returned");
            }, { connection: "archive" });
            recorder.note("the archive transaction settled");
        });

        expect(recorder.timeline()).toEqual(["the commit returned", "sent: ReportSentEvent", "the archive transaction settled"]);
        expect(recorder.deliveries()[0]!.insideOpenTransaction).toBe(true);
        expect(database.statementsOn("archive").map((statement) => statement.text.split(" ")[0])).toEqual(["begin", "commit"]);
    });
});

describe("inside a request, a commit with nothing to write, from work a settled transaction left running", () => {
    test.each(["committed", "rolled back"] as const)("once it has %s: events declared on the commit are refused with TransactionSettledError, and never delivered", async (settledOutcome) => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const refusal = await FailureCapture.rejection(async () => await runWorkLeftRunningByTransaction(database, settledOutcome, async () =>
            {
                await database.engine.commit({ events: [new ReportSentEvent("too late")] });
            }), TransactionSettledError);

            expect(refusal.work).toBe("unit-of-work change");
            expect(refusal.settledOutcome).toBe(settledOutcome);
        });

        expect(recorder.deliveries()).toEqual([]);
    });

    test.each(["committed", "rolled back"] as const)("once it has %s: an event a root staged before the transaction holds is refused with it too, and waits for the next commit, which releases it once", async (settledOutcome) => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.announceLabel();
            repository.stage(basket);

            const refusal = await FailureCapture.rejection(async () => await runWorkLeftRunningByTransaction(database, settledOutcome, async () =>
            {
                await database.engine.commit();
            }), TransactionSettledError);

            expect(refusal.settledOutcome).toBe(settledOutcome);
            expect(recorder.deliveries()).toEqual([]);

            await database.engine.commit();
        });

        expect(recorder.deliveries().map((delivery) => delivery.listenerLabel)).toEqual(["renamed"]);
    });

    test("handing on nothing, it changes nothing outside the transaction, and is not refused", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            await runWorkLeftRunningByTransaction(database, "committed", async () =>
            {
                await database.engine.commit();
            });
        });

        expect(recorder.deliveries()).toEqual([]);
    });
});
