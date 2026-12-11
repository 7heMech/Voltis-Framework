import { afterEach, describe, expect, test } from "bun:test";

import { CommitIntegrityError } from "#voltis/modules/Database/Errors/CommitIntegrityError";
import { ConnectionLostError } from "#voltis/modules/Database/Errors/ConnectionLostError";
import { SerializationFailureError } from "#voltis/modules/Database/Errors/SerializationFailureError";
import { StaleEntityError } from "#voltis/modules/Database/Errors/StaleEntityError";
import { AggregateRepository } from "#voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { uuid } from "#voltis/modules/Database/Schema/Helpers/uuid";
import { AggregateRoot } from "#voltis/modules/Domain/AggregateRoot";
import { DomainEvent } from "#voltis/modules/Domain/DomainEvent";
import { DomainEventNotReleasedError } from "#voltis/modules/Domain/Errors/DomainEventNotReleasedError";
import { Identity } from "#voltis/modules/Domain/Identity";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import {
    Basket,
    BasketCreated,
    BasketDiscarded,
    BasketRenamed,
    BasketRepository,
} from "#voltis/modules/Testing/Internal/Events/DomainEventTestModel";
import { EventRecorder } from "#voltis/modules/Testing/Internal/Events/EventRecorder";
import { installCapturingLogger, warningsCapturedBy } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * A commit releases the domain events of the aggregates it writes, once
 * its writes stand: alone, in its own transaction, or — flushed into a
 * transaction, or writing nothing inside one — at that transaction's
 * outermost COMMIT. It captures each root's events as it is planned and
 * takes those the root still holds, matched by identity, oldest first,
 * stamping each with the root's id; a root it neither wrote nor tracks
 * keeps them. A rollback of the
 * commit puts them back, unstamped, in front of any recorded since; a
 * commit whose writes may stand without its knowing drops them, and one
 * that fails takes none.
 */

const boundDatabases: FakeOrmDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

type BoundWorld = {
    readonly database: FakeOrmDatabase;
    readonly recorder: EventRecorder;
    readonly transport: CapturingTransport;
};

/**
 * A fake holding basket 1 ("weekly") with item 11, whose dispatcher's
 * listeners record every basket event, each delivery noting how many
 * writes and transaction statements the fake had run by then.
 */
function bindWorld(): BoundWorld
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    let database: FakeOrmDatabase | null = null;
    const recorder = new EventRecorder({ observe: () => `after ${database!.nonReadStatementsByLeadingWords().join(", ") || "nothing"}` });

    database = FakeOrmDatabase.bind({
        registerListeners: (events) =>
        {
            events.listen(BasketCreated, recorder.listenerFor("created"));
            events.listen(BasketRenamed, recorder.listenerFor("renamed"));
            events.listen(BasketDiscarded, recorder.listenerFor("discarded"));
        },
    })
        .hold("baskets", [{ id: 1, label: "weekly", deleted_at: null }, { id: 2, label: "spare", deleted_at: null }])
        .hold("basket_items", [{ id: 11, basket_id: 1, quantity: 2 }]);

    boundDatabases.push(database);

    return { database: database, recorder: recorder, transport: transport };
}

const tickets = table("tickets", { id: uuid().primaryKey(), label: text() });

class TicketOpened extends DomainEvent {}

/** An aggregate whose id the application assigns, so it has one before any commit writes it. */
class Ticket extends AggregateRoot<string>
{
    private constructor(identity: Identity<string>, private readonly label: string)
    {
        super(identity);
    }

    public static open(): Ticket
    {
        const ticket = new Ticket(Identity.uuid(), "open");

        ticket.addDomainEvent(new TicketOpened());

        return ticket;
    }

    public static reconstitute(id: string, label: string): Ticket
    {
        return new Ticket(Identity.of(id), label);
    }

    public getLabel(): string
    {
        return this.label;
    }
}

class TicketRepository extends AggregateRepository<typeof tickets, Ticket>
{
    protected readonly table = tickets;

    protected toDomain(row: { readonly id: string; readonly label: string }): Ticket
    {
        return Ticket.reconstitute(row.id, row.label);
    }

    protected toRow(ticket: Ticket): { readonly id: string; readonly label: string }
    {
        return { id: ticket.getId(), label: ticket.getLabel() };
    }
}

/** What a root still holds, read by taking it, as a test may. */
function heldEventsOf(basket: Basket): readonly DomainEvent[]
{
    return basket.pullDomainEvents();
}

/** The aggregate id a released event carries, as a listener reads it. */
function aggregateIdsOf(recorder: EventRecorder): readonly unknown[]
{
    return recorder.events().map((event) => (event as DomainEvent).getAggregateId());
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

describe("a commit releases its aggregates' domain events once its writes stand, in each shape it takes", () => {
    test("a lone INSERT: the new aggregate's event is delivered after it, stamped with the id the database assigned", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const basket = Basket.create("fresh");

            new BasketRepository().stage(basket);
            await database.engine.commit();

            expect(basket.getId()).toBe(101);
        });

        expect(recorder.deliveries().map((delivery) => [delivery.listenerLabel, delivery.observation, delivery.insideOpenTransaction])).toEqual([
            ["created", "after insert into baskets", false],
        ]);
        expect(aggregateIdsOf(recorder)).toEqual([101]);
    });

    test("a commit in its own transaction: delivered after its COMMIT, outside the transaction", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            basket.addItem(5);
            repository.stage(basket);
            await database.engine.commit();
        });

        expect(recorder.deliveries().map((delivery) => [delivery.observation, delivery.insideOpenTransaction])).toEqual([
            ["after begin, insert into basket_items, update baskets set, commit", false],
        ]);
        expect(aggregateIdsOf(recorder)).toEqual([1]);
    });

    test("a flush inside transactional(): held until the outermost COMMIT, and delivered after it", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();

            await database.engine.transactional(async () =>
            {
                const basket = await repository.findOrFail(1);

                basket.rename("monthly");
                repository.stage(basket);
                await database.engine.commit();
                recorder.note("the flush returned");
            });
        });

        expect(recorder.timeline()).toEqual(["the flush returned", "renamed: BasketRenamed"]);
        expect([recorder.deliveries()[0]!.observation, recorder.deliveries()[0]!.insideOpenTransaction]).toEqual(["after begin, savepoint voltis_savepoint_1, update baskets set, release savepoint voltis_savepoint_1, commit", false]);
    });

    test("a commit with nothing to write, outside a transaction: an unchanged aggregate's event is delivered at once", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.announceLabel();
            repository.stage(basket);
            await database.engine.commit();
        });

        expect(recorder.deliveries().map((delivery) => [delivery.listenerLabel, delivery.observation])).toEqual([["renamed", "after nothing"]]);
        expect(aggregateIdsOf(recorder)).toEqual([1]);
    });

    test("a commit with nothing to write inside a transaction: held until the transaction's COMMIT", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();

            await database.engine.transactional(async () =>
            {
                const basket = await repository.findOrFail(1);

                basket.announceLabel();
                repository.stage(basket);
                await database.engine.commit();
                recorder.note("the commit returned");
            });
        });

        expect(recorder.timeline()).toEqual(["the commit returned", "renamed: BasketRenamed"]);
        expect(recorder.deliveries()[0]!.observation).toBe("after begin, commit");
    });

    test("every aggregate the commit writes, in the order it was staged, each one's oldest event first", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const spare = await repository.findOrFail(2);
            const weekly = await repository.findOrFail(1);

            spare.rename("spare one");
            spare.rename("spare two");
            weekly.rename("weekly one");
            repository.stage(spare);
            repository.stage(weekly);
            await database.engine.commit();
        });

        expect(recorder.events().map((event) => (event as BasketRenamed).label)).toEqual(["spare one", "spare two", "weekly one"]);
        expect(aggregateIdsOf(recorder)).toEqual([2, 2, 1]);
    });
});

describe("which roots release their events", () => {
    test("a removed aggregate, retired under the softDeletes option: its event is delivered, stamped with its id", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.discard();
            repository.remove(basket);
            await database.engine.commit();
        });

        expect(recorder.deliveries().map((delivery) => [delivery.listenerLabel, delivery.observation])).toEqual([
            ["discarded", "after update baskets set"],
        ]);
        expect(aggregateIdsOf(recorder)).toEqual([1]);
    });

    test("a hard-deleted aggregate: its event is delivered after its DELETE", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.discard();
            repository.hardDelete(basket);
            await database.engine.commit();
        });

        expect(recorder.timeline()).toEqual(["discarded: BasketDiscarded"]);
        expect(recorder.deliveries()[0]!.observation).toContain("delete from baskets");
        expect(aggregateIdsOf(recorder)).toEqual([1]);
    });

    test("a restored aggregate: an event recorded after its retirement is delivered by the commit that restores it", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            repository.remove(basket);
            await database.engine.commit();
            basket.rename("back again");
            repository.restore(basket);
            await database.engine.commit();
        });

        expect(recorder.timeline()).toEqual(["renamed: BasketRenamed"]);
        expect(aggregateIdsOf(recorder)).toEqual([1]);
    });

    test("a new aggregate unstaged before any commit wrote it keeps its event, which the commit that inserts it releases", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = Basket.create("fresh");

            repository.stage(basket);
            repository.unstage(basket);
            await database.engine.commit();

            expect(recorder.deliveries()).toEqual([]);
            expect(database.writeStatements()).toEqual([]);

            repository.stage(basket);
            await database.engine.commit();
        });

        expect(recorder.timeline()).toEqual(["created: BasketCreated"]);
        expect(aggregateIdsOf(recorder)).toEqual([101]);
    });

    test("a new aggregate removed before any commit wrote it: the commit writes nothing for it, and it keeps its event, unstamped", async () => {
        const { database, recorder } = bindWorld();
        let created: DomainEvent | null = null;

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = Basket.create("fresh");

            repository.stage(basket);
            repository.remove(basket);
            await database.engine.commit();

            const keptEvents = heldEventsOf(basket);

            created = keptEvents[0] ?? null;

            expect(keptEvents.map((event) => event.constructor)).toEqual([BasketCreated]);
        });

        expect(database.writeStatements()).toEqual([]);
        expect(recorder.deliveries()).toEqual([]);
        expect(FailureCapture.thrown(() => created!.getAggregateId(), DomainEventNotReleasedError).message).toContain("BasketCreated");
    });

    test("a new aggregate whose id the application assigned, removed before any commit wrote it: it has an id to stamp, yet keeps its event, unstamped", async () => {
        const { database } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new TicketRepository();
            const ticket = Ticket.open();

            repository.stage(ticket);
            repository.remove(ticket);
            await database.engine.commit();

            expect(database.writeStatements()).toEqual([]);

            const keptEvents = ticket.pullDomainEvents();

            expect(keptEvents).toHaveLength(1);
            expect(FailureCapture.thrown(() => keptEvents[0]!.getAggregateId(), DomainEventNotReleasedError).message).toContain("TicketOpened");
        });
    });

    test("a root whose only write a rollback undid, its removal staged beside the transaction: the next commit has nothing stored to remove, so it writes nothing, and the root keeps its event", async () => {
        const { database } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new TicketRepository();
            const ticket = Ticket.open();
            const flushed = Promise.withResolvers<void>();
            const removalStaged = Promise.withResolvers<void>();

            const [transactionOutcome] = await Promise.allSettled([
                database.engine.transactional(async () =>
                {
                    repository.stage(ticket);
                    await database.engine.commit();
                    flushed.resolve();
                    await removalStaged.promise;

                    throw new RangeError("the work fails");
                }),
                flushed.promise.then(() =>
                {
                    // Work beside the transaction: its staging is not the
                    // transaction's, so the rollback leaves it in place.
                    repository.remove(ticket);
                    removalStaged.resolve();
                }),
            ]);

            expect(transactionOutcome.status).toBe("rejected");

            const insertsSent = database.writeStatements().length;

            await database.engine.commit();

            expect(database.writeStatements()).toHaveLength(insertsSent);

            const keptEvents = ticket.pullDomainEvents();

            expect(keptEvents).toHaveLength(1);
            expect(FailureCapture.thrown(() => keptEvents[0]!.getAggregateId(), DomainEventNotReleasedError).message).toContain("TicketOpened");
        });
    });

    test("an aggregate the commit did not take — never staged — keeps its events, unstamped", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const staged = await repository.findOrFail(1);
            const untouched = await repository.findOrFail(2);

            staged.rename("monthly");
            untouched.rename("left alone");
            repository.stage(staged);
            await database.engine.commit();

            const keptEvents = heldEventsOf(untouched);

            expect(keptEvents.map((event) => (event as BasketRenamed).label)).toEqual(["left alone"]);
            expect(FailureCapture.thrown(() => keptEvents[0]!.getAggregateId(), DomainEventNotReleasedError).message).toContain("BasketRenamed");
        });

        expect(recorder.events().map((event) => (event as BasketRenamed).label)).toEqual(["monthly"]);
    });
});

describe("a rollback puts the events back, unstamped, in front of any recorded since", () => {
    test("a savepoint's rollback after a flush: the flush's event returns, unstamped, ahead of the later one, and the outer COMMIT delivers both once", async () => {
        const { database, recorder } = bindWorld();
        let flushedEvent: BasketRenamed | null = null;
        let laterEvent: BasketRenamed | null = null;

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            await database.engine.transactional(async () =>
            {
                await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
                {
                    flushedEvent = basket.rename("in the savepoint");
                    repository.stage(basket);
                    await database.engine.commit();

                    // Taken by the flush: stamped, though not yet delivered.
                    expect(flushedEvent.getAggregateId()).toBe(1);

                    laterEvent = basket.rename("after the flush");
                    throw new Error("the savepoint rolls back");
                }));

                expect(FailureCapture.thrown(() => flushedEvent!.getAggregateId(), DomainEventNotReleasedError).message).toContain("BasketRenamed");

                repository.stage(basket);
                await database.engine.commit();
            });
        });

        expect(recorder.events()).toHaveLength(2);
        expect(recorder.events()[0]).toBe(flushedEvent!);
        expect(recorder.events()[1]).toBe(laterEvent!);
    });

    test("a transaction's rollback after a flush: nothing is delivered, and the next commit delivers the event once", async () => {
        const { database, recorder } = bindWorld();
        let renamed: BasketRenamed | null = null;

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            renamed = basket.rename("monthly");
            repository.stage(basket);
            await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                await database.engine.commit();
                throw new Error("the work failed");
            }));

            expect(recorder.deliveries()).toEqual([]);
            expect(FailureCapture.thrown(() => renamed!.getAggregateId(), DomainEventNotReleasedError).message).toContain("BasketRenamed");

            repository.stage(basket);
            await database.engine.commit();
        });

        expect(recorder.events()).toEqual([renamed!]);
        expect(aggregateIdsOf(recorder)).toEqual([1]);
    });

    test("a transaction's rollback after a commit with nothing to write: the event it took goes back, unstamped, and the next commit delivers it once", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);
            const announced = basket.announceLabel();

            repository.stage(basket);

            await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                await database.engine.commit();

                throw new RangeError("the work fails");
            }), RangeError);

            expect(recorder.deliveries()).toEqual([]);
            expect(FailureCapture.thrown(() => announced.getAggregateId(), DomainEventNotReleasedError).message).toContain("BasketRenamed");

            repository.stage(basket);
            await database.engine.commit();
        });

        expect(recorder.deliveries().map((delivery) => delivery.listenerLabel)).toEqual(["renamed"]);
        expect(aggregateIdsOf(recorder)).toEqual([1]);
    });

    test("a retried transactional(): the first attempt's flush gives its event back, and the attempt that commits delivers it once", async () => {
        const { database, recorder } = bindWorld();
        let attemptCount = 0;

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");

            await database.engine.transactional(async () =>
            {
                attemptCount += 1;
                repository.stage(basket);
                await database.engine.commit();

                if (attemptCount === 1)
                {
                    throw new SerializationFailureError(
                        "could not serialize access",
                        { sqlState: "40001", sql: "select 1", parameterCount: 0 }
                    );
                }
            }, { retries: 1 });
        });

        expect(attemptCount).toBe(2);
        expect(recorder.timeline()).toEqual(["renamed: BasketRenamed"]);
        expect(aggregateIdsOf(recorder)).toEqual([1]);
    });
});

describe("a commit whose writes may stand without its knowing drops its events, and one that fails takes none", () => {
    test("a COMMIT sent and lost: the events are dropped, the warning counts them, and a retried commit delivers nothing", async () => {
        const { database, recorder, transport } = bindWorld();
        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            basket.rename("twice");
            basket.addItem(5);
            repository.stage(basket);
            database.failNextStatementContaining("commit", FakeOrmDatabase.lostConnectionFailure());

            await FailureCapture.rejection(async () => await database.engine.commit(), ConnectionLostError);

            expect(heldEventsOf(basket)).toEqual([]);

            repository.stage(basket);
            await database.engine.commit();
        });

        expect(recorder.deliveries()).toEqual([]);
        expect((await warningsCapturedBy(transport)).map((warning) => warning.context)).toContainEqual(
            expect.objectContaining({ droppedEventCount: 2, droppedCallbackCount: 0 })
        );
    });

    test("a lone statement lost: its events are dropped and counted, never delivered", async () => {
        const { database, recorder, transport } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            repository.stage(basket);
            database.failNextStatementContaining("update", FakeOrmDatabase.lostConnectionFailure());

            await FailureCapture.rejection(async () => await database.engine.commit(), ConnectionLostError);

            expect(heldEventsOf(basket)).toEqual([]);
        });

        expect(recorder.deliveries()).toEqual([]);
        expect((await warningsCapturedBy(transport)).map((warning) => warning.context)).toContainEqual(
            expect.objectContaining({ stagedWriteCount: 1, droppedEventCount: 1 })
        );
    });

    test("a lone statement whose answer does not match the plan: CommitIntegrityError, and its events dropped with it", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            repository.stage(basket);
            database.reshapeAnswerToNextStatementContaining("update", (answer) => ({ ...answer, affectedCount: 2 }));

            const failure = await FailureCapture.rejection(async () => await database.engine.commit(), CommitIntegrityError);

            expect(failure.rolledBack).toBe(false);
            expect(heldEventsOf(basket)).toEqual([]);
        });

        expect(recorder.deliveries()).toEqual([]);
    });

    test("a commit that fails takes nothing: the root keeps its events, unstamped, and the next commit that stands delivers them", async () => {
        const { database, recorder } = bindWorld();
        let renamed: BasketRenamed | null = null;

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            renamed = basket.rename("monthly");
            repository.stage(basket);
            database.answerNoRowsToNextStatementContaining("update");

            const failure = await FailureCapture.rejection(async () => await database.engine.commit(), StaleEntityError);

            expect(failure.reason).toBe("update-affected-no-row");
            expect(FailureCapture.thrown(() => renamed!.getAggregateId(), DomainEventNotReleasedError).message).toContain("BasketRenamed");

            await database.engine.commit();
        });

        expect(recorder.events()).toEqual([renamed!]);
    });
});

describe("a commit takes the events it captured when it was planned, and no others", () => {
    test("an event recorded while the commit's statement runs waits for the next commit", async () => {
        const { database, recorder } = bindWorld();
        const recordedDuring: BasketRenamed[] = [];

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("planned");
            repository.stage(basket);
            database.whileAnsweringNextStatementContaining("update", () =>
            {
                recordedDuring.push(basket.announceLabel());
            });
            await database.engine.commit();

            expect(recorder.events().map((event) => (event as BasketRenamed).label)).toEqual(["planned"]);

            repository.stage(basket);
            await database.engine.commit();
        });

        expect(recorder.events()).toHaveLength(2);
        expect(recorder.events()[1]).toBe(recordedDuring[0]!);
    });

    test("events pulled while the commit's statement runs are never delivered: the commit takes what is left, which is nothing", async () => {
        const { database, recorder } = bindWorld();
        const pulled: DomainEvent[] = [];

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("planned");
            repository.stage(basket);
            database.whileAnsweringNextStatementContaining("update", () =>
            {
                pulled.push(...basket.pullDomainEvents());
            });
            await database.engine.commit();
        });

        expect(pulled.map((event) => (event as BasketRenamed).label)).toEqual(["planned"]);
        expect(recorder.deliveries()).toEqual([]);
        expect(FailureCapture.thrown(() => pulled[0]!.getAggregateId(), DomainEventNotReleasedError).message).toContain("BasketRenamed");
    });

    test("regression: events pulled while the commit's statement runs, and one recorded after the pull — the new one is not released in the pulled one's place, and waits for the next commit", async () => {
        const { database, recorder } = bindWorld();
        let recordedAfterThePull: BasketRenamed | null = null;

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("planned");
            repository.stage(basket);
            database.whileAnsweringNextStatementContaining("update", () =>
            {
                basket.pullDomainEvents();
                recordedAfterThePull = basket.announceLabel();
            });
            await database.engine.commit();

            expect(recorder.deliveries()).toEqual([]);

            repository.stage(basket);
            await database.engine.commit();
        });

        expect(recorder.events()).toHaveLength(1);
        expect(recorder.events()[0]).toBe(recordedAfterThePull!);
    });

    test("events pulled before the commit are out of release; one recorded after the pull is the only one delivered", async () => {
        const { database, recorder } = bindWorld();

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("first");
            basket.rename("second");

            expect(basket.pullDomainEvents()).toHaveLength(2);

            basket.rename("third");
            repository.stage(basket);
            await database.engine.commit();
        });

        expect(recorder.events().map((event) => (event as BasketRenamed).label)).toEqual(["third"]);
    });
});
