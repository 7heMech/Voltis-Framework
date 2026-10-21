import { afterEach, describe, expect, test } from "bun:test";

import { SerializationFailureError } from "@voltis/modules/Database/Errors/SerializationFailureError";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { UnitOfWorkEngine } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkEngine";

/**
 * A callback queued with the unit of work's `afterCommit()` inside a
 * transaction belongs to the work that queued it. A rollback that undoes
 * that work before a commit takes the callback withdraws it: a retried
 * attempt that queues it again runs it once, and a rolled-back scope's
 * or transaction's callback never rides a later commit. These run no
 * writes — a `commit()` with nothing staged hands its callbacks to the
 * transaction around it, or runs them at once outside one.
 */

const boundDatabases: FakeDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

function buildEngine(): UnitOfWorkEngine
{
    // The manager logs, at shutdown as at work.
    const { restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    const database = FakeDatabase.bind({ withUnitOfWork: true, fallbackApplicationName: "test-app" });

    boundDatabases.push(database);

    return database.engine;
}

async function failureOf(work: Promise<unknown>): Promise<unknown>
{
    return await work.then(() => null, (failure: unknown) => failure);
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

describe("unit-of-work afterCommit() callbacks follow the transaction work that queued them", () => {
    test("a callback queued in an attempt that rolls back before any commit takes it is withdrawn, so the retry's runs once", async () => {
        const engine = buildEngine();
        const ranCallbacks: string[] = [];
        let attemptCount = 0;

        await runInTestRequestScope(async () =>
        {
            await engine.transactional(async () =>
            {
                attemptCount += 1;

                const attemptNumber = attemptCount;

                engine.afterCommit(() =>
                {
                    ranCallbacks.push(`attempt ${attemptNumber}`);
                });

                if (attemptNumber === 1)
                {
                    throw new SerializationFailureError(
                        "could not serialize access",
                        { sqlState: "40001", sql: "select 1", parameterCount: 0 }
                    );
                }

                await engine.commit();
            }, { retries: 1 });
        });

        // Regression: a callback still waiting in the unit of work when
        // its attempt rolled back stayed queued, so the retry's commit
        // ran it beside the retry's own — once per attempt.
        expect(attemptCount).toBe(2);
        expect(ranCallbacks).toEqual(["attempt 2"]);
    });

    test("a callback queued in a savepoint scope that rolls back is withdrawn — that entry alone — while those queued before and beside the scope still run", async () => {
        const engine = buildEngine();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            await engine.transactional(async () =>
            {
                // Still waiting when the scope rolls back, so the rollback
                // must withdraw its own entry, not the first in the queue.
                engine.afterCommit(() =>
                {
                    ranCallbacks.push("before the scope");
                });

                const scopeFailure = await failureOf(
                    boundDatabases[0]!.manager.connection().transaction(async () =>
                    {
                        engine.afterCommit(() =>
                        {
                            ranCallbacks.push("inside the rolled-back scope");
                        });

                        throw new Error("the scope rolls back");
                    })
                );

                expect((scopeFailure as Error).message).toBe("the scope rolls back");

                engine.afterCommit(() =>
                {
                    ranCallbacks.push("beside the scope");
                });

                await engine.commit();
            });
        });

        expect(ranCallbacks).toEqual(["before the scope", "beside the scope"]);
    });

    test("a callback queued in a transaction that rolls back never rides a later commit", async () => {
        const engine = buildEngine();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            const transactionFailure = await failureOf(engine.transactional(async () =>
            {
                engine.afterCommit(() =>
                {
                    ranCallbacks.push("inside the failed transaction");
                });

                throw new Error("the transaction rolls back");
            }));

            expect((transactionFailure as Error).message).toBe("the transaction rolls back");

            // The later commit runs what is still waiting, so the
            // withdrawn callback's absence is not just a commit that ran
            // nothing.
            engine.afterCommit(() =>
            {
                ranCallbacks.push("queued after the failure");
            });

            await engine.commit();
        });

        expect(ranCallbacks).toEqual(["queued after the failure"]);
    });
});
