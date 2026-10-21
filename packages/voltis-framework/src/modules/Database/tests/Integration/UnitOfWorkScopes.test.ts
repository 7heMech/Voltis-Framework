import { afterEach, describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import { db } from "@voltis/modules/Database/Helpers/db";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { flushTestLogger, installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { ManualDatabaseTransaction } from "@voltis/modules/Database/Transactions/ManualDatabaseTransaction";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The unit of work's life across request scopes. Out-of-band work run
 * through `container.runInScope()` gets a scope that ends with the
 * work's outcome, so what a request's end does — the unit of work's
 * report of staged writes never committed, the sweep of a leaked
 * manual transaction — happens for it too. A frame opened by hand whose
 * store is never disposed never reaches that end, which is why the
 * runner exists.
 */

const accounts = table("accounts", { id: idPrimaryKey(), email: text() });

class AccountRepository extends TableRepository<typeof accounts>
{
    protected readonly table = accounts;
}

const boundDatabases: FakeOrmDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

/** A fake database, bound under a logger that captures what it writes. */
function bindDatabaseCapturingLogs(): { readonly database: FakeOrmDatabase; readonly transport: CapturingTransport }
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    const database = FakeOrmDatabase.bind();

    boundDatabases.push(database);

    return { database: database, transport: transport };
}

/** The contexts of the request-end warnings about staged writes never committed. */
async function stagedButUncommittedReports(transport: CapturingTransport): Promise<readonly unknown[]>
{
    await flushTestLogger();

    return transport.records()
        .map((record) => record.context)
        .filter((context) => context !== undefined && "stagedWriteCount" in context);
}

/** Stages a new account, as out-of-band work that forgets to commit does. */
function stageNewAccount(): void
{
    const repository = new AccountRepository();

    repository.stage(repository.make({ email: "late@example.test" }));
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

    for (const restoreLogger of loggerRestorers.splice(0))
    {
        restoreLogger();
    }
});

describe("out-of-band work through container.runInScope() ends its scope with the work's outcome", () => {
    test("staged writes the work never committed are reported when it completes, by table, with no values", async () => {
        const { database, transport } = bindDatabaseCapturingLogs();

        await createTestServiceContainer().runInScope(() =>
        {
            stageNewAccount();
        });

        expect(await stagedButUncommittedReports(transport)).toEqual([{ stagedWriteCount: 1, stagedWritesByTable: { accounts: 1 } }]);
        expect(JSON.stringify(transport.records().map((record) => [record.message, record.context]))).not.toContain("late@example.test");
        expect(database.writeStatements()).toEqual([]);
    });

    test("work that commits what it staged writes it, and nothing is reported", async () => {
        const { database, transport } = bindDatabaseCapturingLogs();

        await createTestServiceContainer().runInScope(async () =>
        {
            stageNewAccount();
            await database.engine.commit();
        });

        expect(database.writeStatements().length).toBe(1);
        expect(await stagedButUncommittedReports(transport)).toEqual([]);
    });

    test("work that throws ends its scope failed, so its uncommitted writes are not reported as forgotten", async () => {
        const { transport } = bindDatabaseCapturingLogs();
        const failure = new Error("The scheduled task failed.");

        const rejection = await createTestServiceContainer().runInScope(() =>
        {
            stageNewAccount();

            throw failure;
        }).catch((runFailure: unknown) => runFailure);

        expect(rejection).toBe(failure);
        expect(await stagedButUncommittedReports(transport)).toEqual([]);
    });

    test("a manual transaction the work leaves open is rolled back when the work ends", async () => {
        bindDatabaseCapturingLogs();

        const leakedHandle = await createTestServiceContainer().runInScope(async () => await db().beginTransaction());

        await waitUntilSettled(leakedHandle);

        expect(leakedHandle.isSettled).toBe(true);
    });
});

describe("a frame opened by hand reaches the scope's end only when its store is disposed", () => {
    test("staged writes in a frame whose store is never disposed are never reported", async () => {
        const { transport } = bindDatabaseCapturingLogs();

        await RequestScope.run(
            {
                requestScopedInstanceStore: new RequestScopedInstanceStore(),
                channel: RequestScopeChannel.OUT_OF_BAND,
                channelContext: {},
                parentFrame: null,
            },
            () =>
            {
                stageNewAccount();
            }
        );

        expect(await stagedButUncommittedReports(transport)).toEqual([]);
    });
});
