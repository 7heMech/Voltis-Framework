import { afterEach, describe, expect, test } from "bun:test";

import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";
import { AfterCommitHookError } from "@voltis/modules/Database/Errors/AfterCommitHookError";
import { DomainEventDispatchError } from "@voltis/modules/Events/Errors/DomainEventDispatchError";
import { EventDeliveryFailedError } from "@voltis/modules/Events/Errors/EventDeliveryFailedError";
import { DispatchChain } from "@voltis/modules/Events/Internal/DispatchChain";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import {
    AuditNoteRepository,
    Basket,
    BasketCreated,
    BasketRenamed,
    BasketReportedEvent,
    BasketRepository,
} from "@voltis/modules/Testing/Internal/Events/DomainEventTestModel";
import { EventRecorder } from "@voltis/modules/Testing/Internal/Events/EventRecorder";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { AfterCommitHookFailureMode } from "@voltis/modules/Database/Types/AfterCommitHookFailureMode";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The hooks a commit runs once it stands: its afterCommit() callbacks,
 * then its domain events' releases, then its declared events, each a
 * position under `afterCommitHookFailure`. A failed delivery — a
 * listener that throws, a declared function that throws, a declared
 * event refused as it is delivered — is logged and the rest run, or,
 * under `throw`, stops the run as `AfterCommitHookError` once the writes
 * stand. A listener may commit in turn, after the commit that released
 * its event, and a cycle of such commits stops at the dispatch depth
 * limit.
 */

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
    readonly transport: CapturingTransport;
};

/**
 * A fake holding baskets 1 ("weekly") and 2 ("spare"), under the
 * failure mode given, whose listeners `registerListeners` registers.
 */
function bindWorld(registerListeners: (events: EventRegistrar) => void, afterCommitHookFailure?: AfterCommitHookFailureMode): BoundWorld
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    const database = FakeOrmDatabase.bind({
        registerListeners: registerListeners,
        ...(afterCommitHookFailure === undefined ? {} : { transactions: { afterCommitHookFailure: afterCommitHookFailure } }),
    })
        .hold("baskets", [{ id: 1, label: "weekly", deleted_at: null }, { id: 2, label: "spare", deleted_at: null }])
        .hold("basket_items", [])
        .hold("audit_notes", []);

    boundDatabases.push(database);

    return { database: database, transport: transport };
}

/** Every statement the fake has run but its reads, by its leading words. */
function statementsSentBy(database: FakeOrmDatabase): readonly string[]
{
    return database.statements()
        .map((statement) => statement.text)
        .filter((statementText) => statementText.startsWith("select ") === false)
        .map((statementText) => statementText.split(" ").slice(0, 3).join(" ").replaceAll('"', ""));
}

/** The failed hooks logged so far: their position and the failure's message. */
async function failedHooksLogged(transport: CapturingTransport): Promise<readonly { readonly hookPosition: number; readonly error: string }[]>
{
    await log().flush();

    return transport.records()
        .filter((record) => record.level === LogLevel.ERROR)
        .map((record) => record.context as { readonly hookPosition: number; readonly error: string });
}

/** A listener closure that throws `message`. */
function failingWith(message: string): () => never
{
    return () =>
    {
        throw new Error(message);
    };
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

describe("the order of a commit's hooks", () => {
    test("its callbacks, then each written root's events in staging order, then its declared events", async () => {
        const recorder = new EventRecorder();
        const { database } = bindWorld((events) =>
        {
            events.listen(BasketRenamed, recorder.listenerFor("renamed"));
            events.listen(ReportSentEvent, recorder.listenerFor("sent"));
        });

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const spare = await repository.findOrFail(2);
            const weekly = await repository.findOrFail(1);

            database.engine.afterCommit(() =>
            {
                recorder.note("first callback");
            });
            spare.rename("spare one");
            spare.rename("spare two");
            weekly.rename("weekly one");
            repository.stage(spare);
            repository.stage(weekly);
            database.engine.afterCommit(() =>
            {
                recorder.note("second callback");
            });
            await database.engine.commit({ events: [new ReportSentEvent("first"), new ReportSentEvent("second")] });
        });

        expect(recorder.timeline()).toEqual([
            "first callback",
            "second callback",
            "renamed: BasketRenamed",
            "renamed: BasketRenamed",
            "renamed: BasketRenamed",
            "sent: ReportSentEvent",
            "sent: ReportSentEvent",
        ]);
        expect(recorder.events().map((event) => (event as BasketRenamed | ReportSentEvent) instanceof BasketRenamed
            ? (event as BasketRenamed).label
            : (event as ReportSentEvent).reportName)).toEqual(["spare one", "spare two", "weekly one", "first", "second"]);
    });

    test("inside transactional(): each flush's hooks in their order, then the afterCommit option, then the transaction's declared events", async () => {
        const recorder = new EventRecorder();
        const { database } = bindWorld((events) =>
        {
            events.listen(BasketRenamed, recorder.listenerFor("renamed"));
            events.listen(ReportSentEvent, recorder.listenerFor("sent"));
            events.listen(BasketReportedEvent, recorder.listenerFor("reported"));
        });

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();

            await database.engine.transactional(async () =>
            {
                const basket = await repository.findOrFail(1);

                database.engine.afterCommit(() =>
                {
                    recorder.note("callback before the flush");
                });
                basket.rename("monthly");
                repository.stage(basket);
                await database.engine.commit({ events: [new ReportSentEvent("flush")] });
                database.engine.afterCommit(() =>
                {
                    recorder.note("callback after the flush");
                });
                await database.engine.commit();

                return basket.getId();
            }, {
                afterCommit: () =>
                {
                    recorder.note("afterCommit option");
                },
                events: (basketId) => [new BasketReportedEvent(basketId)],
            });
        });

        expect(recorder.timeline()).toEqual([
            "callback before the flush",
            "renamed: BasketRenamed",
            "sent: ReportSentEvent",
            "callback after the flush",
            "afterCommit option",
            "reported: BasketReportedEvent",
        ]);
    });
});

describe("a delivery that fails once its commit has stood", () => {
    test("under log, the failure is logged, naming the listener, the event and the cause, and the hooks after it still run", async () => {
        const recorder = new EventRecorder();
        const { database, transport } = bindWorld((events) =>
        {
            events.listen(BasketRenamed, failingWith("mailer unreachable"));
            events.listen(ReportSentEvent, recorder.listenerFor("sent"));
        });

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            repository.stage(basket);
            await database.engine.commit({ events: [new ReportSentEvent("after the failure")] });
        });

        const [failedHook, ...otherFailures] = await failedHooksLogged(transport);

        expect(otherFailures).toEqual([]);
        expect(failedHook!.hookPosition).toBe(1);
        expect(failedHook!.error).toContain("failed handling BasketRenamed after its commit had stood: Error: mailer unreachable");
        expect(failedHook!.error).toContain("the test suite");
        expect(recorder.timeline()).toEqual(["sent: ReportSentEvent"]);
        expect(database.writeStatements()).toHaveLength(1);
    });

    test("under throw, the run stops with AfterCommitHookError at the hook's position, its cause the delivery failure, the write still standing", async () => {
        const recorder = new EventRecorder();
        const { database } = bindWorld((events) =>
        {
            events.listen(BasketCreated, failingWith("mailer unreachable"));
            events.listen(ReportSentEvent, recorder.listenerFor("sent"));
        }, "throw");

        await runInTestRequestScope(async () =>
        {
            const basket = Basket.create("fresh");

            new BasketRepository().stage(basket);
            database.engine.afterCommit(() =>
            {
                recorder.note("callback");
            });

            const failure = await FailureCapture.rejection(
                async () => await database.engine.commit({ events: [new ReportSentEvent("never reached")] }),
                AfterCommitHookError
            );

            // The callback is position 1, the release position 2.
            expect(failure.hookPosition).toBe(2);
            expect(failure.cause).toBeInstanceOf(EventDeliveryFailedError);
            expect((failure.cause as EventDeliveryFailedError).eventName).toBe("BasketCreated");
            expect(((failure.cause as Error).cause as Error).message).toBe("mailer unreachable");
            expect(basket.getId()).toBe(101);
        });

        expect(recorder.timeline()).toEqual(["callback"]);
    });

    test("a declared function that throws fails its own position, its error unwrapped, behind the releases, which were delivered", async () => {
        const recorder = new EventRecorder();
        const { database } = bindWorld((events) => events.listen(BasketRenamed, recorder.listenerFor("renamed")), "throw");

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            basket.rename("twice");
            repository.stage(basket);

            const failure = await FailureCapture.rejection(async () => await database.engine.commit({
                events: () =>
                {
                    throw new RangeError("the report could not be built");
                },
            }), AfterCommitHookError);

            expect(failure.hookPosition).toBe(3);
            expect(failure.cause).toBeInstanceOf(RangeError);
            expect((failure.cause as Error).message).toBe("the report could not be built");
        });

        expect(recorder.timeline()).toEqual(["renamed: BasketRenamed", "renamed: BasketRenamed"]);
    });

    test("under log, a declared function that throws is logged, and the commit returns", async () => {
        const { database, transport } = bindWorld(() => undefined);

        await runInTestRequestScope(async () =>
        {
            await database.engine.commit({
                events: () =>
                {
                    throw new RangeError("the report could not be built");
                },
            });
        });

        expect(await failedHooksLogged(transport)).toEqual([{ hookPosition: 1, error: "the report could not be built" }]);
    });

    test("a declared function returning something other than a list of events fails as a hook, never as the commit", async () => {
        const { database } = bindWorld(() => undefined, "throw");

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            repository.stage(basket);

            const failure = await FailureCapture.rejection(
                // @ts-expect-error — a function returning nothing, as untyped code could pass one.
                async () => await database.engine.commit({ events: () => undefined }),
                AfterCommitHookError
            );

            expect(failure.cause).toBeInstanceOf(TypeError);
            expect(database.writeStatements()).toHaveLength(1);
        });
    });

    test("a domain event a declared function returns is refused as its hook runs, so the events before it are delivered", async () => {
        const recorder = new EventRecorder();
        const { database } = bindWorld((events) => events.listen(ReportSentEvent, recorder.listenerFor("sent")), "throw");

        await runInTestRequestScope(async () =>
        {
            const failure = await FailureCapture.rejection(async () => await database.engine.commit({
                events: () => [new ReportSentEvent("delivered"), new BasketRenamed("forged")],
            }), AfterCommitHookError);

            expect(failure.hookPosition).toBe(2);
            expect(failure.cause).toBeInstanceOf(DomainEventDispatchError);
        });

        expect(recorder.timeline()).toEqual(["sent: ReportSentEvent"]);
    });
});

describe("a delivery from a commit outside any request scope, once the transaction around it has stood, fails as one from inside a request does", () => {
    /** A listener of reports that fails for the report named `failingReportName` and records the rest. */
    function reportsFailingOn(failingReportName: string, recorder: EventRecorder): (events: EventRegistrar) => void
    {
        return (events) => events.listen(ReportSentEvent, async (event) =>
        {
            if (event.reportName === failingReportName)
            {
                throw new Error("mailer unreachable");
            }

            await recorder.listenerFor("sent")(event);
        });
    }

    test("under log, the failure is logged, naming the event and the cause, the commit having returned, and the events after it still run", async () => {
        const recorder = new EventRecorder();
        const { database, transport } = bindWorld(reportsFailingOn("breaks", recorder));

        await database.engine.transactional(async () =>
        {
            await database.engine.commit({ events: [new ReportSentEvent("breaks"), new ReportSentEvent("after the failure")] });
            recorder.note("the commit returned");
        });

        const [failedHook, ...otherFailures] = await failedHooksLogged(transport);

        expect(otherFailures).toEqual([]);
        expect(failedHook!.hookPosition).toBe(1);
        expect(failedHook!.error).toContain("failed handling ReportSentEvent after its commit had stood: Error: mailer unreachable");
        expect(recorder.timeline()).toEqual(["the commit returned", "sent: ReportSentEvent"]);
    });

    test("under throw, the transaction's call rejects with AfterCommitHookError at the hook's position, its cause the delivery failure, the COMMIT standing", async () => {
        const recorder = new EventRecorder();
        const { database } = bindWorld(reportsFailingOn("breaks", recorder), "throw");

        const failure = await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
        {
            await database.engine.commit({ events: [new ReportSentEvent("delivered"), new ReportSentEvent("breaks"), new ReportSentEvent("never reached")] });
            recorder.note("the commit returned");
        }), AfterCommitHookError);

        expect(failure.hookPosition).toBe(2);
        expect(failure.cause).toBeInstanceOf(EventDeliveryFailedError);
        expect(((failure.cause as Error).cause as Error).message).toBe("mailer unreachable");
        expect(statementsSentBy(database)).toEqual(["begin", "commit"]);
        expect(recorder.timeline()).toEqual(["the commit returned", "sent: ReportSentEvent"]);
    });

    test("a domain event a declared function returns is refused as its hook runs, so the events before it are delivered", async () => {
        const recorder = new EventRecorder();
        const { database } = bindWorld((events) => events.listen(ReportSentEvent, recorder.listenerFor("sent")), "throw");

        const failure = await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
        {
            await database.engine.commit({
                events: () => [new ReportSentEvent("delivered"), new BasketRenamed("forged")],
            });
        }), AfterCommitHookError);

        expect(failure.hookPosition).toBe(2);
        expect(failure.cause).toBeInstanceOf(DomainEventDispatchError);
        expect(recorder.timeline()).toEqual(["sent: ReportSentEvent"]);
    });

    test("a declared function that throws becomes a failing hook: the commit returns, the work carries on, and the COMMIT stands", async () => {
        const recorder = new EventRecorder();
        const { database, transport } = bindWorld((events) => events.listen(ReportSentEvent, recorder.listenerFor("sent")));

        await database.engine.transactional(async () =>
        {
            await database.engine.commit({
                events: () =>
                {
                    throw new RangeError("the report could not be built");
                },
            });
            recorder.note("the commit returned");
            await database.engine.commit({ events: [new ReportSentEvent("carried on")] });
        });

        const [failedHook, ...otherFailures] = await failedHooksLogged(transport);

        expect(otherFailures).toEqual([]);
        expect(failedHook!.hookPosition).toBe(1);
        expect(failedHook!.error).toContain("the report could not be built");
        expect(statementsSentBy(database)).toEqual(["begin", "commit"]);
        expect(recorder.timeline()).toEqual(["the commit returned", "sent: ReportSentEvent"]);
    });
});

describe("a listener that commits", () => {
    /** A listener of `BasketRenamed` that notes the rename and commits the note. */
    function auditRenames(outcomes: string[]): (events: EventRegistrar) => void
    {
        return (events) => events.listen(BasketRenamed, async (event) =>
        {
            const notes = new AuditNoteRepository();

            notes.stage(notes.make({ body: `basket ${String(event.getAggregateId())} renamed ${event.label}` }));
            await boundDatabases.at(-1)!.engine.commit();
            outcomes.push(`committed in a transaction: ${String(statementsSentBy(boundDatabases.at(-1)!).includes("begin"))}`);
        });
    }

    test("after a commit outside any transaction: its own commit runs after the one that released the event", async () => {
        const outcomes: string[] = [];
        const { database } = bindWorld(auditRenames(outcomes), "throw");

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("monthly");
            repository.stage(basket);
            await database.engine.commit();
        });

        expect(statementsSentBy(database)).toEqual(["update baskets set", "insert into audit_notes"]);
        expect(outcomes).toEqual(["committed in a transaction: false"]);
        expect(database.insertedRowsSoFar().map((row) => row.cells.get("body"))).toEqual(["basket 1 renamed monthly"]);
    });

    test("after a transaction's COMMIT: its own commit runs alone, outside the transaction that has settled", async () => {
        const outcomes: string[] = [];
        const { database } = bindWorld(auditRenames(outcomes), "throw");

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();

            await database.engine.transactional(async () =>
            {
                const basket = await repository.findOrFail(1);

                basket.rename("monthly");
                repository.stage(basket);
                await database.engine.commit();
            });
        });

        expect(statementsSentBy(database)).toEqual([
            "begin",
            "savepoint voltis_savepoint_1",
            "update baskets set",
            "release savepoint voltis_savepoint_1",
            "commit",
            "insert into audit_notes",
        ]);
        expect(outcomes).toHaveLength(1);
    });

    test("a cycle of listeners that commit — each rename's listener renaming again — stops at the dispatch depth limit, never hanging", async () => {
        let deliveries = 0;
        const { database, transport } = bindWorld((events) => events.listen(BasketRenamed, async () =>
        {
            deliveries += 1;

            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename(`rename ${deliveries}`);
            repository.stage(basket);
            await boundDatabases.at(-1)!.engine.commit();
        }));

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("start");
            repository.stage(basket);
            await database.engine.commit();
        });

        // Each delivery is one level deeper than the one whose listener
        // committed it; the delivery past the limit is refused, and the
        // refusal is logged as that commit's failed hook.
        expect(deliveries).toBe(DispatchChain.MAXIMUM_DISPATCH_DEPTH);

        const failures = await failedHooksLogged(transport);

        expect(failures).toHaveLength(1);
        expect(failures[0]!.error).toContain(`passed ${DispatchChain.MAXIMUM_DISPATCH_DEPTH} levels`);
        expect(failures[0]!.error).toContain("BasketRenamed → BasketRenamed");
    }, 20_000);
});
