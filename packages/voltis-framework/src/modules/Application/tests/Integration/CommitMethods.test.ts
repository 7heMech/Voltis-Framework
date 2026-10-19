import { afterEach, describe, expect, test } from "bun:test";

import { Handler } from "@voltis/modules/Application/Handler";
import { Service } from "@voltis/modules/Application/Service";
import { Command } from "@voltis/modules/Console/Command";
import { UnitOfWorkUnavailableError } from "@voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { resetGlobalDatabaseManager } from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { resetGlobalUnitOfWorkEngine } from "@voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { Controller } from "@voltis/modules/Http/Controllers/Controller";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { TransactionalOptions } from "@voltis/modules/Database/Orm/Types/TransactionalOptions";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";

/**
 * The five unit-of-work methods every application base carries —
 * `Service` and `Handler`, `Controller` and `Middleware`, and `Command` —
 * each one line handing its call to the request's unit of work. Every
 * case runs once per base, so a base whose method stopped reaching the
 * unit of work, or reached the wrong one of its methods, fails here.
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

class NoteCommand extends Command
{
    public handle(): number
    {
        return Command.SUCCESS;
    }
}

/**
 * The five methods as these cases call them. `protected` is a
 * compile-time rule, pinned by the types test beside this one; these
 * cases pin what each method does when it runs.
 */
type UnitOfWorkMethods = {
    commit(): Promise<void>;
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
];

const boundDatabases: FakeOrmDatabase[] = [];

function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind().hold("notes", [{ id: 1, body: "stored" }]);

    boundDatabases.push(database);

    return database;
}

/** The statements the database was sent, by their text, minus the reads. */
function writesOf(database: FakeOrmDatabase): readonly string[]
{
    return database.statements().map((statement) => statement.text).filter((statementText) => statementText.startsWith("select") === false);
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

    test("clear() stops tracking the request's objects, so a find() after it reads the row again, as a new object", async () => {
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
