import { afterEach, describe, expect, test } from "bun:test";

import { ApplicationEvent } from "@voltis/modules/Application/ApplicationEvent";
import { Handler } from "@voltis/modules/Application/Handler";
import { Job } from "@voltis/modules/Application/Job";
import { Listener } from "@voltis/modules/Application/Listener";
import { Service } from "@voltis/modules/Application/Service";
import { Subscriber } from "@voltis/modules/Application/Subscriber";
import { Command } from "@voltis/modules/Console/Command";
import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { UnitOfWorkUnavailableError } from "@voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { resetGlobalDatabaseManager } from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { resetGlobalUnitOfWorkEngine } from "@voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import { hasGlobalQueueManager, resetGlobalQueueManager } from "@voltis/modules/Queue/Internal/GlobalQueueManagerAccessor";
import { Queue } from "@voltis/modules/Queue/Queue";
import type { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { DomainEvent } from "@voltis/modules/Domain/DomainEvent";
import { DomainEventDispatchError } from "@voltis/modules/Events/Errors/DomainEventDispatchError";
import { Events } from "@voltis/modules/Events/Events";
import { hasGlobalEventDispatcher, resetGlobalEventDispatcher } from "@voltis/modules/Events/Internal/GlobalEventDispatcherAccessor";
import { Controller } from "@voltis/modules/Http/Controllers/Controller";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { createJsonRequestContext } from "@voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { TestEventDispatcher } from "@voltis/modules/Testing/Internal/Events/TestEventDispatcher";
import type { CommitOptions } from "@voltis/modules/Database/Orm/Types/CommitOptions";
import type { TransactionalOptions } from "@voltis/modules/Database/Orm/Types/TransactionalOptions";
import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";

/**
 * The five unit-of-work methods every application base carries —
 * `Service` and `Handler`, `Controller` and `Middleware`, `Command`,
 * and `Listener` and `Subscriber` — each one line handing its call to
 * the request's unit of work. The
 * first group's cases run once per base, so a base whose method stopped
 * reaching the unit of work, or reached the wrong one of its methods,
 * fails there. The groups after it pin how the bases' calls compose:
 * one base's transaction inside another's, and a middleware committing
 * what the route's handler staged.
 *
 * Outside any request scope, with nothing bound, `commit()`,
 * `discard()` and `clear()` do nothing: that is what lets a handler be
 * unit-tested without a database or a request.
 */

const notes = table("notes", { id: idPrimaryKey(), body: text() });

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

class NoteService extends Service {}

class NoteHandler extends Handler {}

class NoteControllerDefinition extends Controller {}

class NoteMiddleware extends Middleware
{
    public async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return await next();
    }
}

/** Commits once the rest of the request has run, as a unit-of-work middleware does. */
class CommittingMiddleware extends Middleware
{
    public async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        const response = await next();

        await this.commit();

        return response;
    }
}

class NoteCommand extends Command
{
    public handle(): number
    {
        return Command.SUCCESS;
    }
}

class NoteListener extends Listener {}

class NoteSubscriber extends Subscriber {}

class NoteJob extends Job
{
    public handle(): void
    {
        // Exists only to instantiate the abstract base.
    }
}

class NoteArchivedEvent extends ApplicationEvent {}

class NoteRewritten extends DomainEvent {}

/**
 * The methods as these cases call them: the five unit-of-work methods
 * and `dispatch()`. `protected` is a compile-time rule, pinned by the
 * types test beside this one; these cases pin what each method does
 * when it runs.
 */
type UnitOfWorkMethods = {
    commit(options?: CommitOptions): Promise<void>;
    dispatch(event: DispatchableEvent): Promise<void>;
    queue(job: unknown, payload?: unknown): Promise<void>;
    transactional<ResultType>(work: () => Promise<ResultType>, options?: TransactionalOptions<ResultType>): Promise<ResultType>;
    discard(): void;
    afterCommit(callback: () => void | Promise<void>): void;
    clear(): void;
};

const BASES: readonly (readonly [string, () => UnitOfWorkMethods])[] = [
    ["Service", (): UnitOfWorkMethods => new NoteService() as unknown as UnitOfWorkMethods],
    ["Handler", (): UnitOfWorkMethods => new NoteHandler() as unknown as UnitOfWorkMethods],
    ["Controller", (): UnitOfWorkMethods => new NoteControllerDefinition() as unknown as UnitOfWorkMethods],
    ["Middleware", (): UnitOfWorkMethods => new NoteMiddleware() as unknown as UnitOfWorkMethods],
    ["Command", (): UnitOfWorkMethods => new NoteCommand() as unknown as UnitOfWorkMethods],
    ["Listener", (): UnitOfWorkMethods => new NoteListener() as unknown as UnitOfWorkMethods],
    ["Subscriber", (): UnitOfWorkMethods => new NoteSubscriber() as unknown as UnitOfWorkMethods],
    ["Job", (): UnitOfWorkMethods => new NoteJob() as unknown as UnitOfWorkMethods],
];

const boundDatabases: FakeOrmDatabase[] = [];

function bindDatabase(registerListeners?: (events: EventRegistrar) => void): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind(registerListeners === undefined ? {} : { registerListeners: registerListeners })
        .hold("notes", [{ id: 1, body: "stored" }]);

    boundDatabases.push(database);

    return database;
}

/** The statements the database was sent, by their text, minus the reads. */
function writesOf(database: FakeOrmDatabase): readonly string[]
{
    return database.statements().map((statement) => statement.text).filter((statementText) => statementText.startsWith("select") === false);
}

/** The statements the database was sent, minus the reads, an INSERT by its table alone. */
function transactionShapeOf(database: FakeOrmDatabase): readonly string[]
{
    return writesOf(database).map((statementText) => statementText.startsWith("insert") ? statementText.split(" ").slice(0, 3).join(" ") : statementText);
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe.each(BASES)("%s's unit-of-work methods", (_baseName, makeBase) => {
    test("commit() writes what the request staged, whichever repository staged it", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "new" }));
            await makeBase().commit();
        });

        expect(database.writeStatements()).toHaveLength(1);
        expect(database.writeStatements()[0]).toStartWith('insert into "notes"');
    });

    test("discard() drops what is staged, so the commit after it writes nothing", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const base = makeBase();

            repository.stage(repository.make({ body: "new" }));
            base.discard();
            await base.commit();
        });

        expect(database.writeStatements()).toEqual([]);
    });

    test("afterCommit() queues a callback that the next commit runs, once its writes stand", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const ranAfterWrites: number[] = [];

        await runInTestRequestScope(async () =>
        {
            const base = makeBase();

            repository.stage(repository.make({ body: "new" }));
            base.afterCommit(() =>
            {
                ranAfterWrites.push(database.writeStatements().length);
            });

            expect(ranAfterWrites).toEqual([]);
            await base.commit();
        });

        expect(ranAfterWrites).toEqual([1]);
    });

    test("clear() lets go of the request's objects from its identity map, so a find() after it reads the row again, as a new object", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const base = makeBase();
            const first = await repository.findOrFail(1);
            const held = await repository.findOrFail(1);

            base.clear();

            const reread = await repository.findOrFail(1);

            expect([held === first, reread === first]).toEqual([true, false]);
        });

        expect(database.statements().filter((statement) => statement.text.startsWith("select"))).toHaveLength(2);
    });

    test("transactional() runs work in a transaction that commits, the commit inside it writing into it, and returns what work returned", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        const result = await runInTestRequestScope(async () =>
        {
            const base = makeBase();

            return await base.transactional(async () =>
            {
                repository.stage(repository.make({ body: "new" }));
                await base.commit();

                return "done";
            });
        });

        expect(result).toBe("done");
        expect(writesOf(database).map((statementText) => statementText.split(" ")[0])).toEqual(["begin", "savepoint", "insert", "release", "commit"]);
    });

    test("after its request scope ended, every method is refused as scope-ended, naming itself, and nothing is sent", async () => {
        const database = bindDatabase();
        const base = makeBase();
        const endedStore = new RequestScopedInstanceStore();

        endedStore.dispose({ outcome: "completed" });

        const refusals = await runInTestRequestScope(async () => [
            await FailureCapture.rejection(async () => await base.commit(), UnitOfWorkUnavailableError),
            await FailureCapture.rejection(async () => await base.transactional(async () => "never run"), UnitOfWorkUnavailableError),
            FailureCapture.thrown(() => base.discard(), UnitOfWorkUnavailableError),
            FailureCapture.thrown(() => base.afterCommit(() => undefined), UnitOfWorkUnavailableError),
            FailureCapture.thrown(() => base.clear(), UnitOfWorkUnavailableError),
        ], { store: endedStore });

        expect(refusals.map((refusal) => [refusal.reason, refusal.operation])).toEqual([
            ["scope-ended", "commit()"],
            ["scope-ended", "transactional()"],
            ["scope-ended", "discard()"],
            ["scope-ended", "afterCommit()"],
            ["scope-ended", "clear()"],
        ]);
        expect(database.statements()).toEqual([]);
    });

    test("outside any request scope, with nothing bound, commit(), discard() and clear() do nothing and afterCommit() is refused", async () => {
        resetGlobalUnitOfWorkEngine();
        resetGlobalDatabaseManager();

        const base = makeBase();

        await base.commit();
        base.discard();
        base.clear();

        let refusal: unknown = null;

        try
        {
            base.afterCommit(() => undefined);
        }
        catch (failure)
        {
            refusal = failure;
        }

        expect(refusal).toBeInstanceOf(UnitOfWorkUnavailableError);
        expect([(refusal as UnitOfWorkUnavailableError).reason, (refusal as UnitOfWorkUnavailableError).operation]).toEqual(["no-scope", "afterCommit()"]);
    });
});

describe.each(BASES)("%s's event methods", (_baseName, makeBase) => {
    afterEach(() =>
    {
        resetGlobalEventDispatcher();
    });

    test("dispatch() with no application booted delivers to nobody and checks nothing, so a class's unit test needs no events wiring", async () => {
        const base = makeBase();

        // Neither throws: not even the domain event is refused, as nothing is bound to refuse it.
        await base.dispatch(new NoteArchivedEvent());
        await base.dispatch(new NoteRewritten());

        expect(hasGlobalEventDispatcher()).toBe(false);
    });

    test("dispatch() reaches the bound dispatcher's listeners, and a domain event is refused there", async () => {
        const heard: string[] = [];

        Events.bind(TestEventDispatcher.build(createTestServiceContainer(), (events) => events.listen(NoteArchivedEvent, () =>
        {
            heard.push("listener");
        })));

        const base = makeBase();

        await base.dispatch(new NoteArchivedEvent());
        await FailureCapture.rejection(() => base.dispatch(new NoteRewritten()), DomainEventDispatchError);

        expect(heard).toEqual(["listener"]);
    });

    test("queue() with no application booted queues nowhere and checks nothing, so a class's unit test needs no queue wiring", async () => {
        const base = makeBase();

        // Does not throw, though this is no job: nothing is bound to refuse it.
        await base.queue(NoteArchivedEvent);

        expect(hasGlobalQueueManager()).toBe(false);
    });

    test("queue() reaches the bound manager with its job, payload and options", async () => {
        const pushes: unknown[][] = [];

        Queue.bind({
            push: async (...pushArguments: unknown[]) =>
            {
                pushes.push(pushArguments);
            },
        } as unknown as QueueManager);

        try
        {
            await makeBase().queue(NoteArchivedEvent, { noteId: 1 });

            expect(pushes).toEqual([[NoteArchivedEvent, { noteId: 1 }]]);
        }
        finally
        {
            resetGlobalQueueManager();
        }
    });

    test("commit({ events }) delivers the declared events once the writes stand, and refuses a domain event in them before any SQL", async () => {
        const heard: string[] = [];
        const database = bindDatabase((events) => events.listen(NoteArchivedEvent, () =>
        {
            heard.push(`listener after ${database.writeStatements().length} write(s)`);
        }));
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "new" }));
            await makeBase().commit({ events: [new NoteArchivedEvent()] });

            repository.stage(repository.make({ body: "refused" }));
            await FailureCapture.rejection(() => makeBase().commit({ events: [new NoteRewritten() as never] }), DomainEventDispatchError);
        });

        expect(heard).toEqual(["listener after 1 write(s)"]);
        expect(database.writeStatements()).toHaveLength(1);
    });

    test("commit({ events }) outside any request scope writes nothing and dispatches the declared events at once, through the engine", async () => {
        const heard: string[] = [];
        const database = bindDatabase((events) => events.listen(NoteArchivedEvent, () =>
        {
            heard.push("listener");
        }));

        await makeBase().commit({ events: [new NoteArchivedEvent()] });
        await makeBase().commit({ events: () => [new NoteArchivedEvent()] });

        expect(heard).toEqual(["listener", "listener"]);
        expect(database.statements()).toEqual([]);
    });

    test("commit({ events }) outside any request scope with nothing booted does nothing: no listener can exist, and a declared function is not called", async () => {
        resetGlobalUnitOfWorkEngine();
        resetGlobalDatabaseManager();

        let functionCalls = 0;

        await makeBase().commit({ events: [new NoteArchivedEvent()] });
        await makeBase().commit({
            events: () =>
            {
                functionCalls += 1;

                return [new NoteArchivedEvent()];
            },
        });

        expect(functionCalls).toBe(0);
    });

    test("transactional(work, { events }) delivers its events after the COMMIT, with what work returned", async () => {
        const heard: string[] = [];
        const database = bindDatabase((events) => events.listen(NoteArchivedEvent, () =>
        {
            heard.push(`listener after ${transactionShapeOf(database).join(", ")}`);
        }));

        await runInTestRequestScope(async () =>
        {
            const result = await makeBase().transactional(async () => 7, { events: (count) => Array.from({ length: count === 7 ? 1 : 0 }, () => new NoteArchivedEvent()) });

            expect(result).toBe(7);
        });

        expect(heard).toEqual(["listener after begin, commit"]);
    });
});

describe("transactional() from two bases, one inside the other", () => {
    test("the inner one joins the outer's transaction as a savepoint scope, so both commits land in one transaction", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const service = new NoteService() as unknown as UnitOfWorkMethods;
        const handler = new NoteHandler() as unknown as UnitOfWorkMethods;

        await runInTestRequestScope(async () =>
        {
            await service.transactional(async () =>
            {
                repository.stage(repository.make({ body: "staged in the service" }));
                await service.commit();

                await handler.transactional(async () =>
                {
                    repository.stage(repository.make({ body: "staged in the handler" }));
                    await handler.commit();
                });
            });
        });

        // The handler's commit flushes in a savepoint inside its own
        // transactional()'s, and the one COMMIT is the service's.
        expect(transactionShapeOf(database)).toEqual([
            "begin",
            'savepoint "voltis_savepoint_1"',
            'insert into "notes"',
            'release savepoint "voltis_savepoint_1"',
            'savepoint "voltis_savepoint_2"',
            'savepoint "voltis_savepoint_3"',
            'insert into "notes"',
            'release savepoint "voltis_savepoint_3"',
            'release savepoint "voltis_savepoint_2"',
            "commit",
        ]);
    });

    test("an inner one that fails, caught by the outer, rolls back its own commit alone, and the outer's commit stands", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const service = new NoteService() as unknown as UnitOfWorkMethods;
        const handler = new NoteHandler() as unknown as UnitOfWorkMethods;
        const innerFailure = new Error("the handler's work fails after its commit");

        await runInTestRequestScope(async () =>
        {
            await service.transactional(async () =>
            {
                const outerNote = repository.make({ body: "committed by the service" });
                const innerNote = repository.make({ body: "committed by the handler, then rolled back" });

                repository.stage(outerNote);
                await service.commit();

                const caught = await FailureCapture.rejection(async () => await handler.transactional(async () =>
                {
                    repository.stage(innerNote);
                    await handler.commit();

                    throw innerFailure;
                }));

                // The rollback also took back, in memory, the key the inner
                // commit gave its note; the outer commit's note keeps its own.
                expect(caught).toBe(innerFailure);
                expect([Object.hasOwn(outerNote, "id"), Object.hasOwn(innerNote, "id")]).toEqual([true, false]);
            });
        });

        // The rollback goes to the savepoint the handler's transactional()
        // opened, which its commit's flush had been released into.
        expect(transactionShapeOf(database)).toEqual([
            "begin",
            'savepoint "voltis_savepoint_1"',
            'insert into "notes"',
            'release savepoint "voltis_savepoint_1"',
            'savepoint "voltis_savepoint_2"',
            'savepoint "voltis_savepoint_3"',
            'insert into "notes"',
            'release savepoint "voltis_savepoint_3"',
            'rollback to savepoint "voltis_savepoint_2"',
            'release savepoint "voltis_savepoint_2"',
            "commit",
        ]);
    });
});

describe("a middleware committing after next()", () => {
    test("writes what the route's handler staged, the middleware and the handler sharing the request's one unit of work", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const container = createTestServiceContainer();
        const router = new Router();

        router.post("/notes", (context) =>
        {
            repository.stage(repository.make({ body: "staged by the handler" }));

            return context.response.json({ staged: true });
        });
        router.compile(container);

        const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry().registerBeforeMiddleware(CommittingMiddleware), null, {
            serviceContainer: container,
        });
        const response = await kernel.handle(createJsonRequestContext("/notes", { method: "POST" }));

        expect(response.status).toBe(200);
        expect(database.writeStatements()).toHaveLength(1);
        expect(database.writeStatements()[0]).toStartWith('insert into "notes"');
    });
});
