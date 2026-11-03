import { afterEach, describe, expect, test } from "bun:test";

import { Listener } from "@voltis/modules/Application/Listener";
import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeEndedError } from "@voltis/modules/Container/RequestScope/Errors/RequestScopeEndedError";
import { AfterCommitHookError } from "@voltis/modules/Database/Errors/AfterCommitHookError";
import { UnitOfWorkUnavailableError } from "@voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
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
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInEndingTestRequestScope, runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";

/**
 * Events after a commit stay with the request that committed: a listener
 * class is resolved in that request's scope, so two requests committing
 * at once meet their own listener instances and their own request-scoped
 * services, and a commit that settles after its request has ended
 * delivers nothing. A commit made inside an enclosing transaction —
 * from `runInScope()` work, or an in-process command's frame — hands its
 * events to that transaction, whose COMMIT delivers them in the frame
 * that settles it.
 */

/** What one request's listeners heard, kept in that request's scope. */
class RequestTrail
{
    public readonly entries: string[] = [];
}

class TrailRenames extends Listener
{
    public constructor(private readonly trail: RequestTrail)
    {
        super();
    }

    public handle(event: BasketRenamed): void
    {
        this.trail.entries.push(`heard ${event.label}`);
    }
}

const boundDatabases: FakeOrmDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

/** A fake holding basket 1 ("weekly"), with the listeners `registerListeners` registers. */
function bindDatabase(registerListeners: (events: EventRegistrar) => void, afterCommitHookFailure?: "throw"): FakeOrmDatabase
{
    const { restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    const database = FakeOrmDatabase.bind({
        registerListeners: registerListeners,
        ...(afterCommitHookFailure === undefined ? {} : { transactions: { afterCommitHookFailure: afterCommitHookFailure } }),
    })
        .hold("baskets", [{ id: 1, label: "weekly", deleted_at: null }])
        .hold("basket_items", []);

    boundDatabases.push(database);

    return database;
}

/** Loads basket 1, renames it and commits, in the calling request. */
async function renameAndCommit(database: FakeOrmDatabase, label: string): Promise<void>
{
    const repository = new BasketRepository();
    const basket = await repository.findOrFail(1);

    basket.rename(label);
    repository.stage(basket);
    await database.engine.commit();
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

describe("two requests committing at once", () => {
    test("each request's listener is resolved in its own scope: its own instance, its own request-scoped trail", async () => {
        const instances: TrailRenames[] = [];
        const database = bindDatabase((events) => events.listen(BasketRenamed, TrailRenames));

        database.container.bindFactoryRequestScoped(RequestTrail, () => new RequestTrail());
        database.container.bindFactory(TrailRenames, async (context) =>
        {
            const listener = new TrailRenames(await context.resolve(RequestTrail));

            instances.push(listener);

            return listener;
        });

        const trailOf = async (store: RequestScopedInstanceStore): Promise<readonly string[]> =>
            [...(await database.container.resolve(RequestTrail, store)).entries];

        // The first request's UPDATE is held until the second request has
        // committed and heard its own event.
        const firstUpdate = database.holdNextStatementContaining("update");
        const firstRequest = runInEndingTestRequestScope(async (store) =>
        {
            await renameAndCommit(database, "first");

            return await trailOf(store);
        });

        await firstUpdate.reached;

        const secondTrail = await runInEndingTestRequestScope(async (store) =>
        {
            await renameAndCommit(database, "second");

            return await trailOf(store);
        });

        firstUpdate.release();

        expect(secondTrail).toEqual(["heard second"]);
        expect(await firstRequest).toEqual(["heard first"]);
        expect(instances).toHaveLength(2);
        expect(instances[0]).not.toBe(instances[1]);
    });

    test("each delivery runs in the frame of the request whose commit released it", async () => {
        const recorder = new EventRecorder();
        const database = bindDatabase((events) => events.listen(BasketRenamed, recorder.listenerFor("renamed")));
        const frames: (RequestScopeFrame | null)[] = [];
        const firstUpdate = database.holdNextStatementContaining("update");
        const firstRequest = runInTestRequestScope(async () =>
        {
            frames[0] = RequestScope.currentFrame();
            await renameAndCommit(database, "first");
        });

        await firstUpdate.reached;
        await runInTestRequestScope(async () =>
        {
            frames[1] = RequestScope.currentFrame();
            await renameAndCommit(database, "second");
        });
        firstUpdate.release();
        await firstRequest;

        expect(recorder.deliveries().map((delivery) => [(delivery.event as BasketRenamed).label, delivery.frame === frames[0], delivery.frame === frames[1]])).toEqual([
            ["second", false, true],
            ["first", true, false],
        ]);
    });
});

describe("events after a request has ended", () => {
    test("a commit still running when its request ends delivers none of its events — its aggregate's nor those declared on it — and is refused once its write stands", async () => {
        const recorder = new EventRecorder();
        const database = bindDatabase((events) =>
        {
            events.listen(BasketRenamed, recorder.listenerFor("renamed"));
            events.listen(BasketReportedEvent, recorder.listenerFor("reported"));
        });
        const heldUpdate = database.holdNextStatementContaining("update");
        const lateCommits: Promise<unknown>[] = [];

        await runInEndingTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("late");
            repository.stage(basket);
            // Left unawaited: the request ends while its UPDATE is held.
            lateCommits.push(database.engine.commit({ events: [new BasketReportedEvent(1)] }).then(() => null, (failure: unknown) => failure));
            await heldUpdate.reached;
        });

        heldUpdate.release();

        const failure = await lateCommits[0];

        expect(failure).toBeInstanceOf(UnitOfWorkUnavailableError);
        expect((failure as UnitOfWorkUnavailableError).reason).toBe("scope-ended");
        expect(recorder.deliveries()).toEqual([]);
        expect(database.writeStatements()).toHaveLength(1);
    });

    test("a commit that stood in time, whose hooks outlive the request, has each later delivery refused as its request's scope has ended", async () => {
        const recorder = new EventRecorder();
        const database = bindDatabase((events) => events.listen(BasketRenamed, recorder.listenerFor("renamed")), "throw");
        const { promise: firstHookRunning, resolve: noteFirstHookRunning } = Promise.withResolvers<void>();
        const { promise: requestEnded, resolve: noteRequestEnded } = Promise.withResolvers<void>();
        const lateCommits: Promise<unknown>[] = [];

        await runInEndingTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.rename("on time");
            repository.stage(basket);
            // The first hook waits for the request to end, so the release
            // behind it runs once it has.
            database.engine.afterCommit(async () =>
            {
                noteFirstHookRunning();
                await requestEnded;
            });
            lateCommits.push(database.engine.commit().then(() => null, (failure: unknown) => failure));

            // The request ends once the write stands and its hooks have begun.
            await firstHookRunning;
        });

        noteRequestEnded();

        const failure = await lateCommits[0];

        expect(failure).toBeInstanceOf(AfterCommitHookError);
        expect((failure as AfterCommitHookError).hookPosition).toBe(2);
        expect((failure as AfterCommitHookError).cause).toBeInstanceOf(RequestScopeEndedError);
        expect(recorder.deliveries()).toEqual([]);
        expect(database.writeStatements()).toHaveLength(1);
    });
});

describe("an aggregate built outside any request", () => {
    test("no request's unit of work takes it, so its events are released to none", async () => {
        const recorder = new EventRecorder();
        const database = bindDatabase((events) => events.listen(BasketCreated, recorder.listenerFor("created")));
        const builtAtBoot = Basket.create("shared");
        const stageInARequest = async (): Promise<UntrackedRowError> => await runInTestRequestScope(async () =>
        {
            const refusal = FailureCapture.thrown(() => new BasketRepository().stage(builtAtBoot), UntrackedRowError);

            await database.engine.commit();

            return refusal;
        });

        const refusals = [await stageInARequest(), await stageInARequest()];

        expect(refusals.map((refusal) => refusal.reason)).toEqual(["not-request-owned", "not-request-owned"]);
        expect(recorder.deliveries()).toEqual([]);
        expect(database.writeStatements()).toEqual([]);
        expect(builtAtBoot.pullDomainEvents().map((event) => event.constructor)).toEqual([BasketCreated]);
    });
});

describe("a commit inside an enclosing transaction made from another request's frame", () => {
    test("runInScope() work: its flush's events wait for the enclosing COMMIT, and are delivered in the frame that settles it", async () => {
        const recorder = new EventRecorder();
        const database = bindDatabase((events) => events.listen(BasketRenamed, recorder.listenerFor("renamed")));
        let outerFrame: RequestScopeFrame | null = null;

        await runInTestRequestScope(async () =>
        {
            outerFrame = RequestScope.currentFrame();

            await database.engine.transactional(async () =>
            {
                await database.container.runInScope(async () =>
                {
                    await renameAndCommit(database, "out of band");
                });

                recorder.note("runInScope() returned");
            });
        });

        expect(recorder.timeline()).toEqual(["runInScope() returned", "renamed: BasketRenamed"]);
        expect(recorder.deliveries()[0]!.frame).toBe(outerFrame!);
        expect(recorder.deliveries()[0]!.insideLiveScope).toBe(true);
    });

    test("runInScope() work, then the enclosing transaction rolls back: nothing is delivered, and putting the events back fails nothing", async () => {
        const recorder = new EventRecorder();
        const database = bindDatabase((events) => events.listen(BasketRenamed, recorder.listenerFor("renamed")));

        await runInTestRequestScope(async () =>
        {
            const failure = await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                await database.container.runInScope(async () =>
                {
                    await renameAndCommit(database, "out of band");
                });

                throw new Error("the enclosing work fails");
            }));

            expect((failure as Error).message).toBe("the enclosing work fails");
        });

        expect(recorder.deliveries()).toEqual([]);
    });

    test("an in-process command's frame: its events wait for its caller's COMMIT, and are delivered in the caller's frame", async () => {
        const recorder = new EventRecorder();
        const database = bindDatabase((events) => events.listen(BasketRenamed, recorder.listenerFor("renamed")));
        let callerFrame: RequestScopeFrame | null = null;

        await runInTestRequestScope(async () =>
        {
            callerFrame = RequestScope.currentFrame();

            await database.engine.transactional(async () =>
            {
                // A command called in-process: a frame of its own, its store
                // ended with it, belonging to the caller's request.
                await runInEndingTestRequestScope(async () =>
                {
                    await renameAndCommit(database, "from the command");
                }, { outcome: "completed" }, { parentFrame: RequestScope.currentFrame() });

                recorder.note("the command returned");
            });
        });

        expect(recorder.timeline()).toEqual(["the command returned", "renamed: BasketRenamed"]);
        expect(recorder.deliveries()[0]!.frame).toBe(callerFrame!);
    });
});
