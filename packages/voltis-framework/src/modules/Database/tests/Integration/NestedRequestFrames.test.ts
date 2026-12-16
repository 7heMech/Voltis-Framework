import { afterEach, describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import { ManualTransactionOpenError } from "#voltis/modules/Database/Errors/ManualTransactionOpenError";
import { UnitOfWorkUnavailableError } from "#voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { db } from "#voltis/modules/Database/Helpers/db";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { ManualDatabaseTransaction } from "#voltis/modules/Database/Transactions/ManualDatabaseTransaction";

/**
 * What the database shares across the frames of one request. A command
 * an HTTP handler calls in-process runs in a frame of its own whose
 * `parentFrame` is the handler's: it keeps its own store, and with it
 * its own unit of work, while the request's sticky read-your-writes
 * flags and the refusal to commit beside an open `beginTransaction()`
 * handle span the whole request. A handle a frame opens is still swept
 * when that frame's own scope ends. A frame opened with no parent link
 * shares nothing, and staging with no frame at all — as a command
 * declaring `runsInRequestScope = false` runs — is refused.
 *
 * The frames here are TEST frames standing in for the handler's and the
 * command's: the console suite pins that the kernel links them so.
 */

const accounts = table("accounts", { id: idPrimaryKey(), email: text() });

class AccountRepository extends TableRepository<typeof accounts>
{
    protected readonly table = accounts;
}

const boundDatabases: FakeOrmDatabase[] = [];

function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind({ withReadReplica: true });

    boundDatabases.push(database);

    return database;
}

/** Runs `work` in a frame of its own whose parent is the current frame, as an in-process command's is. */
async function inCommandFrame<ResultType>(work: () => Promise<ResultType>, store?: RequestScopedInstanceStore): Promise<ResultType>
{
    return await runInTestRequestScope(work, { parentFrame: RequestScope.currentFrame(), ...(store === undefined ? {} : { store: store }) });
}

/** Runs `work` in a frame opened inside the current one with no parent link: a request of its own. */
async function inUnlinkedFrame<ResultType>(work: () => Promise<ResultType>): Promise<ResultType>
{
    return await runInTestRequestScope(work);
}

/**
 * The side the one statement `work` sends runs on. The fake lists each
 * connection's statements in turn, so the side is read from which
 * side's count grew, never from a statement's position in the list.
 */
async function sideTakenBy(database: FakeOrmDatabase, work: () => Promise<unknown>): Promise<ConnectionSide>
{
    const countOn = (side: ConnectionSide): number => database.statements().filter((statement) => statement.side === side).length;
    const [writesBefore, readsBefore] = [countOn(ConnectionSide.Write), countOn(ConnectionSide.Read)];

    await work();

    const [newWrites, newReads] = [countOn(ConnectionSide.Write) - writesBefore, countOn(ConnectionSide.Read) - readsBefore];

    if (newWrites + newReads !== 1)
    {
        throw new Error(`Expected the work to send one statement, but it sent ${newWrites} on the write side and ${newReads} on the read side.`);
    }

    return newWrites === 1 ? ConnectionSide.Write : ConnectionSide.Read;
}

/** What `work` throws, failing the test when it throws nothing. */
async function rejectionOf(work: () => Promise<unknown>): Promise<unknown>
{
    try
    {
        await work();
    }
    catch (rejection)
    {
        return rejection;
    }

    throw new Error("Expected the work to throw, but it returned.");
}

/** Waits, at most `timeoutMs`, until `handle` has settled; fails naming the handle's connection if it never does. */
async function waitUntilSettled(handle: ManualDatabaseTransaction, timeoutMs: number = 2_000): Promise<void>
{
    const deadline = performance.now() + timeoutMs;

    while (handle.isSettled === false)
    {
        if (performance.now() > deadline)
        {
            throw new Error(`The manual transaction on '${handle.connectionName}' never settled within ${timeoutMs}ms.`);
        }

        await new Promise((resolve) => setTimeout(resolve, 5));
    }
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("sticky read-your-writes flags are the request's, shared by every frame of it", () => {
    test("a command frame reads on the write side once the handler that called it has written", async () => {
        const database = bindDatabase();

        await runInTestRequestScope(async () =>
        {
            await db().update("update accounts set email = email");

            expect(await sideTakenBy(database, async () => await inCommandFrame(async () => await new AccountRepository().all()))).toBe(ConnectionSide.Write);
        });
    });

    test("the handler reads on the write side once a command it called has written", async () => {
        const database = bindDatabase();

        await runInTestRequestScope(async () =>
        {
            await inCommandFrame(async () => await db().update("update accounts set email = email"));

            expect(await sideTakenBy(database, async () => await new AccountRepository().all())).toBe(ConnectionSide.Write);
        });
    });

    test("a frame with no parent link shares no flags: its writes leave the handler's reads on the read side, and the handler's leave its", async () => {
        const database = bindDatabase();

        await runInTestRequestScope(async () =>
        {
            await inUnlinkedFrame(async () => await db().update("update accounts set email = email"));

            expect(await sideTakenBy(database, async () => await new AccountRepository().all())).toBe(ConnectionSide.Read);

            await db().update("update accounts set email = email");

            expect(await sideTakenBy(database, async () => await inUnlinkedFrame(async () => await new AccountRepository().all()))).toBe(ConnectionSide.Read);
        });
    });
});

describe("the refusal to commit beside an open manual transaction spans the request", () => {
    test("a command frame's commit is refused while the handler holds a beginTransaction() handle on the same connection, before any SQL", async () => {
        const database = bindDatabase();

        await runInTestRequestScope(async () =>
        {
            const handle = await db().beginTransaction();
            const seenBeforeCommand = database.statements().length;

            const refusal = await inCommandFrame(async () => await rejectionOf(async () =>
            {
                new AccountRepository().stage(new AccountRepository().make({ email: "a@example.test" }));
                await database.engine.commit();
            }));

            expect(refusal).toBeInstanceOf(ManualTransactionOpenError);
            expect(database.statements().slice(seenBeforeCommand)).toEqual([]);

            await handle.rollback();
        });
    });

    test("a command frame's commit is refused beside a handle it opened itself, as any frame's is", async () => {
        const database = bindDatabase();

        await runInTestRequestScope(async () =>
        {
            await inCommandFrame(async () =>
            {
                const handle = await db().beginTransaction();
                const refusal = await rejectionOf(async () =>
                {
                    new AccountRepository().stage(new AccountRepository().make({ email: "a@example.test" }));
                    await database.engine.commit();
                });

                expect(refusal).toBeInstanceOf(ManualTransactionOpenError);
                await handle.rollback();
            });
        });
    });

    test("a frame with no parent link is not refused for the handler's handle: it is a request of its own", async () => {
        const database = bindDatabase();

        await runInTestRequestScope(async () =>
        {
            const handle = await db().beginTransaction();

            await inUnlinkedFrame(async () =>
            {
                new AccountRepository().stage(new AccountRepository().make({ email: "a@example.test" }));
                await database.engine.commit();
            });

            expect(database.writeStatements().some((statementText) => statementText.startsWith("insert into \"accounts\""))).toBe(true);

            await handle.rollback();
        });
    });
});

describe("a handle a command frame leaks is swept when that frame's own scope ends", () => {
    test("the leaked handle is rolled back at the command's end, while the handler's scope still runs", async () => {
        bindDatabase();
        const commandStore = new RequestScopedInstanceStore();

        await runInTestRequestScope(async () =>
        {
            const leakedHandle = await inCommandFrame(async () => await db().beginTransaction(), commandStore);

            expect(leakedHandle.isSettled).toBe(false);

            // The kernel disposes the command's store when the command
            // returns; the handler's scope runs on.
            commandStore.dispose({ outcome: "completed" });
            await waitUntilSettled(leakedHandle);

            expect(RequestScope.hasActiveFrame()).toBe(true);
        });
    });
});

describe("staging with no frame at all is refused, though the code that called it runs in one", () => {
    test("stage() inside runOutside() is refused with no-scope, and never lands in the caller's unit of work", async () => {
        const database = bindDatabase();

        await runInTestRequestScope(async () =>
        {
            const refusal = await rejectionOf(async () => RequestScope.runOutside(() =>
            {
                new AccountRepository().stage(new AccountRepository().make({ email: "a@example.test" }));
            }));

            expect(refusal).toBeInstanceOf(UnitOfWorkUnavailableError);
            expect((refusal as UnitOfWorkUnavailableError).reason).toBe("no-scope");

            // The caller's own commit has nothing to write.
            await database.engine.commit();
            expect(database.writeStatements()).toEqual([]);
        });
    });
});
