import { afterEach, describe, expect, test } from "bun:test";

import { AfterCommitHookError } from "@voltis/modules/Database/Errors/AfterCommitHookError";
import { CommitIntegrityError } from "@voltis/modules/Database/Errors/CommitIntegrityError";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { SerializationFailureError } from "@voltis/modules/Database/Errors/SerializationFailureError";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeDatabase } from "@voltis/modules/Testing/Internal/Database/FakeDatabase";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { PromiseSettlement } from "@voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";
import type { UnitOfWorkEngine } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkEngine";
import type { DatabaseTransactionsConfig } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * A callback queued with the unit of work's `afterCommit()` inside a
 * transaction belongs to the work that queued it. A rollback that undoes
 * that work before a commit takes the callback withdraws it: a retried
 * attempt that queues it again runs it once, and a rolled-back scope's
 * or transaction's callback never rides a later commit. A `commit()`
 * with nothing staged hands its callbacks to the transaction around it,
 * or runs them at once outside one; one that writes runs them once its
 * writes are applied, or hands them to the transaction around it, whose
 * COMMIT runs them. The `transactional()` option `afterCommit` runs once,
 * after the outermost COMMIT, with what the final attempt returned. A
 * failing callback is logged and the rest run, or, under the `throw`
 * policy, stops the run with `AfterCommitHookError` once the writes
 * stand.
 */

const notes = table("notes", { id: idPrimaryKey(), body: text() });

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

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

const boundOrmDatabases: FakeOrmDatabase[] = [];

/** A fake ORM database under the transactions settings given, logging to a capture. */
function bindOrmDatabase(transactions?: DatabaseTransactionsConfig): { readonly database: FakeOrmDatabase; readonly transport: CapturingTransport }
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    const database = FakeOrmDatabase.bind(transactions === undefined ? {} : { transactions: transactions });

    boundOrmDatabases.push(database);

    return { database: database, transport: transport };
}

/** The error-level records logged so far, by message and context. */
async function loggedErrors(transport: CapturingTransport): Promise<readonly { readonly message: string; readonly context: unknown }[]>
{
    await log().flush();

    return transport.records()
        .filter((record) => record.level === LogLevel.ERROR)
        .map((record) => ({ message: record.message, context: record.context }));
}

/** The statements a fake has run so far, by their text. */
function statementTextsOf(database: FakeOrmDatabase): readonly string[]
{
    return database.statements().map((statement) => statement.text);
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

    for (const database of boundOrmDatabases.splice(0))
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

describe("unit-of-work afterCommit() callbacks around a commit that writes", () => {
    test("run once the commit's writes are applied: a callback sees the key the INSERT returned", async () => {
        const { database } = bindOrmDatabase();
        const repository = new NoteRepository();
        const seenKeys: unknown[] = [];

        await runInTestRequestScope(async () =>
        {
            const note = repository.make({ body: "first" });

            repository.stage(note);
            database.engine.afterCommit(() =>
            {
                seenKeys.push((note as { id?: number }).id);
            });
            await database.engine.commit();
        });

        expect(seenKeys).toEqual([101]);
    });

    test("inside a transaction, a commit hands the callbacks waiting for it to the transaction, whose COMMIT runs them; one queued after it belongs to the transaction too, so the COMMIT drops it, reported, and no later commit runs it", async () => {
        const { database, transport } = bindOrmDatabase();
        const repository = new NoteRepository();
        const ranCallbacks: string[] = [];
        const lastStatementBeforeEach: (string | undefined)[] = [];

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                database.engine.afterCommit(() =>
                {
                    ranCallbacks.push("queued before the commit");
                    lastStatementBeforeEach.push(statementTextsOf(database).at(-1));
                });
                repository.stage(repository.make({ body: "first" }));
                await database.engine.commit();

                expect(ranCallbacks).toEqual([]);

                database.engine.afterCommit(() =>
                {
                    ranCallbacks.push("queued after the commit");
                });
            });

            expect(ranCallbacks).toEqual(["queued before the commit"]);

            await database.engine.commit();
        });
        await log().flush();

        expect(ranCallbacks).toEqual(["queued before the commit"]);
        expect(lastStatementBeforeEach).toEqual(["commit"]);
        expect(transport.records().filter((record) => record.level === LogLevel.WARN).map((record) => record.context)).toEqual([
            { connection: "primary", droppedCallbackCount: 1 },
        ]);
    });

    test("inside a transaction, a commit with nothing to write hands its callbacks to the transaction: its COMMIT runs them, and a rollback drops them", async () => {
        const { database } = bindOrmDatabase();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                database.engine.afterCommit(() =>
                {
                    ranCallbacks.push("in the transaction that commits");
                });
                await database.engine.commit();

                expect(ranCallbacks).toEqual([]);
            });

            await failureOf(database.engine.transactional(async () =>
            {
                database.engine.afterCommit(() =>
                {
                    ranCallbacks.push("in the transaction that rolls back");
                });
                await database.engine.commit();

                throw new Error("the work fails, so the transaction rolls back");
            }));
        });

        expect(ranCallbacks).toEqual(["in the transaction that commits"]);
    });

    test("a commit with nothing to write, outside any transaction, runs its callbacks before it returns", async () => {
        const { database } = bindOrmDatabase();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            database.engine.afterCommit(() =>
            {
                ranCallbacks.push("queued with nothing staged");
            });
            await database.engine.commit();

            expect(ranCallbacks).toEqual(["queued with nothing staged"]);
        });

        expect(statementTextsOf(database)).toEqual([]);
    });
});

describe("callbacks stay with the commit that captures them", () => {
    test.each(["one statement", "its own transaction", "an ambient transaction"] as const)("a commit with %s leaves a later write's callback waiting when that write fails", async (shape) => {
        const { database } = bindOrmDatabase();
        const repository = new NoteRepository();
        const firstStatementEntered = Promise.withResolvers<void>();
        const ranCallbacks: string[] = [];
        const laterFailure = new Error("the later INSERT fails");

        await runInTestRequestScope(async () =>
        {
            const commitBoth = async (): Promise<void> =>
            {
                repository.stage(repository.make({ body: "first" }));

                if (shape === "its own transaction")
                {
                    repository.stage(repository.make({ body: "second" }));
                }

                database.engine.afterCommit(() =>
                {
                    ranCallbacks.push("original");
                });
                database.whileAnsweringNextStatementContaining('insert into "notes"', () => firstStatementEntered.resolve());

                const firstCommit = database.engine.commit();

                await firstStatementEntered.promise;
                repository.stage(repository.make({ body: "later" }));
                database.engine.afterCommit(() =>
                {
                    ranCallbacks.push("later");
                });
                await firstCommit;

                database.failNextStatementContaining('insert into "notes"', laterFailure);

                expect(await FailureCapture.rejection(async () => await database.engine.commit())).toBe(laterFailure);
            };

            if (shape === "an ambient transaction")
            {
                await database.engine.transactional(commitBoth);
            }
            else
            {
                await commitBoth();
            }
        });

        expect(ranCallbacks).toEqual(["original"]);
        expect(database.insertedRowsSoFar().some((inserted) => inserted.cells.get("body") === "later")).toBe(false);
    });

    test.each(["definite rollback", "lost statement", "mismatched answer", "lost COMMIT"] as const)("a %s affects only captured callbacks, leaving later callbacks for their own writes", async (outcome) => {
        const { database } = bindOrmDatabase();
        const repository = new NoteRepository();
        const firstStatementEntered = Promise.withResolvers<void>();
        const ranCallbacks: string[] = [];
        const statementFailure = outcome === "definite rollback"
            ? new Error("the INSERT fails, so its transaction rolls back")
            : new ConnectionLostError("the fake database", "the connection dropped");

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "first" }));

            if (outcome === "definite rollback" || outcome === "lost COMMIT")
            {
                repository.stage(repository.make({ body: "second" }));
            }

            database.engine.afterCommit(() =>
            {
                ranCallbacks.push("original");
            });
            database.whileAnsweringNextStatementContaining('insert into "notes"', () => firstStatementEntered.resolve());

            if (outcome === "mismatched answer")
            {
                database.reshapeAnswerToNextStatementContaining('insert into "notes"', (answer) => ({ ...answer, rows: [] }));
            }
            else
            {
                database.failNextStatementContaining(outcome === "lost COMMIT" ? "commit" : 'insert into "notes"', statementFailure);
            }

            const failedCommit = FailureCapture.rejection(async () => await database.engine.commit());

            await firstStatementEntered.promise;
            repository.stage(repository.make({ body: "later" }));
            database.engine.afterCommit(() =>
            {
                ranCallbacks.push("later");
            });

            const failure = await failedCommit;

            if (outcome === "mismatched answer")
            {
                expect(failure).toBeInstanceOf(CommitIntegrityError);
            }
            else
            {
                expect(failure).toBe(statementFailure);
            }

            expect(ranCallbacks).toEqual([]);

            await database.engine.commit();
        });

        expect(ranCallbacks).toEqual(outcome === "definite rollback" ? ["original", "later"] : ["later"]);
        expect(database.insertedRowsSoFar().some((inserted) => inserted.cells.get("body") === "later")).toBe(true);
    });
});

describe("afterCommit() callbacks can await another commit", () => {
    test.each([
        ["nothing to write", []],
        ["one statement", ["original"]],
        ["its own transaction", ["first", "second"]],
    ] as const)("a commit with %s releases its write turn before its callback commits a follow-up row", async (_, initialBodies) => {
        const { database } = bindOrmDatabase({ afterCommitHookFailure: "throw" });
        const repository = new NoteRepository();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            const initialNotes = initialBodies.map((body) =>
            {
                const note = repository.make({ body: body });

                repository.stage(note);

                return note;
            });

            database.engine.afterCommit(async () =>
            {
                expect(initialNotes.map((note) => repository.persisted(note).id)).toEqual(initialBodies.map((_, index) => 101 + index));

                const followUp = repository.make({ body: "follow-up" });

                repository.stage(followUp);
                database.engine.afterCommit(() =>
                {
                    ranCallbacks.push("follow-up");
                });
                await database.engine.commit();

                expect(repository.persisted(followUp).id).toBe(101 + initialBodies.length);
                ranCallbacks.push("original");
            });

            expect(await PromiseSettlement.fulfilledWithin(database.engine.commit(), 250)).toBe(true);
        });

        expect(ranCallbacks).toEqual(["follow-up", "original"]);
        expect(database.insertedRowsSoFar().map((inserted) => inserted.cells.get("body"))).toEqual([...initialBodies, "follow-up"]);
    });

    test("a waiting callback keeps its public commit pending while a later commit can write and apply its row", async () => {
        const { database } = bindOrmDatabase({ afterCommitHookFailure: "throw" });
        const repository = new NoteRepository();
        const callbackEntered = Promise.withResolvers<void>();
        const finishCallback = Promise.withResolvers<void>();
        let hasFirstCommitResolved = false;

        await runInTestRequestScope(async () =>
        {
            const first = repository.make({ body: "first" });

            repository.stage(first);
            database.engine.afterCommit(async () =>
            {
                callbackEntered.resolve();
                await finishCallback.promise;
            });

            const firstCommit = database.engine.commit().then(() =>
            {
                hasFirstCommitResolved = true;
            });

            await callbackEntered.promise;

            const second = repository.make({ body: "second" });

            repository.stage(second);

            const secondCommit = database.engine.commit();

            try
            {
                expect(await PromiseSettlement.fulfilledWithin(secondCommit, 250)).toBe(true);
                expect([repository.persisted(first).id, repository.persisted(second).id]).toEqual([101, 102]);
                expect(hasFirstCommitResolved).toBe(false);
            }
            finally
            {
                finishCallback.resolve();
                await Promise.all([firstCommit, secondCommit]);
            }

            expect(hasFirstCommitResolved).toBe(true);
        });

        expect(database.insertedRowsSoFar().map((inserted) => inserted.cells.get("body"))).toEqual(["first", "second"]);
    });
});

describe("the transactional() option afterCommit", () => {
    test("runs once, after the outermost COMMIT, with what the final attempt returned, after every callback queued inside the work", async () => {
        const { database } = bindOrmDatabase();
        const repository = new NoteRepository();
        const ranCallbacks: string[] = [];
        let attemptCount = 0;

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                attemptCount += 1;

                const attemptNumber = attemptCount;

                database.engine.afterCommit(() =>
                {
                    ranCallbacks.push(`queued inside attempt ${attemptNumber}`);
                });
                repository.stage(repository.make({ body: `written by attempt ${attemptNumber}` }));
                await database.engine.commit();

                if (attemptNumber === 1)
                {
                    throw new SerializationFailureError(
                        "could not serialize access",
                        { sqlState: "40001", sql: "select 1", parameterCount: 0 }
                    );
                }

                return `the result of attempt ${attemptNumber}`;
            }, {
                retries: 1,
                afterCommit: (result) =>
                {
                    ranCallbacks.push(`the option, with ${result}`);
                },
            });
        });

        expect(attemptCount).toBe(2);
        expect(ranCallbacks).toEqual(["queued inside attempt 2", "the option, with the result of attempt 2"]);
    });

    test("a transactional() that rolls back never runs it", async () => {
        const { database } = bindOrmDatabase();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            const rollback = await failureOf(database.engine.transactional(async () =>
            {
                throw new Error("the work fails, so the transaction rolls back");
            }, {
                afterCommit: () =>
                {
                    ranCallbacks.push("the option");
                },
            }));

            expect((rollback as Error).message).toBe("the work fails, so the transaction rolls back");
        });

        expect(ranCallbacks).toEqual([]);
    });

    test("a nested transactional()'s option waits for the outermost COMMIT, and runs once", async () => {
        const { database } = bindOrmDatabase();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                await database.engine.transactional(async () => "the inner result", {
                    afterCommit: (result) =>
                    {
                        ranCallbacks.push(`the inner option, with ${result}, after ${statementTextsOf(database).at(-1) ?? "nothing"}`);
                    },
                });

                expect(ranCallbacks).toEqual([]);
            });
        });

        expect(ranCallbacks).toEqual(["the inner option, with the inner result, after commit"]);
    });
});

describe("a failing unit-of-work callback", () => {
    test("under the log policy, is logged naming the connection whose commit it followed, and the callbacks after it still run", async () => {
        const { database, transport } = bindOrmDatabase();
        const repository = new NoteRepository();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "first" }));
            database.engine.afterCommit(() =>
            {
                throw new Error("the first callback's own failure");
            });
            database.engine.afterCommit(() =>
            {
                ranCallbacks.push("the second callback");
            });
            await database.engine.commit();
        });

        expect(ranCallbacks).toEqual(["the second callback"]);
        expect(await loggedErrors(transport)).toEqual([{
            message: "An afterCommit hook (position 1) on 'primary' failed — the commit stood; remaining hooks continue (afterCommitHookFailure: \"log\").",
            context: { connection: "primary", hookPosition: 1, error: "the first callback's own failure" },
        }]);
    });

    test("under the log policy, after a commit that had nothing to write, the log says so, naming no connection", async () => {
        const { database, transport } = bindOrmDatabase();

        await runInTestRequestScope(async () =>
        {
            database.engine.afterCommit(() =>
            {
                throw new Error("the callback's own failure");
            });
            await database.engine.commit();
        });

        expect(await loggedErrors(transport)).toEqual([{
            message: "An afterCommit callback (position 1) failed after a commit() that had nothing to write; remaining callbacks continue (afterCommitHookFailure: \"log\").",
            context: { hookPosition: 1, error: "the callback's own failure" },
        }]);
    });

    test("under the throw policy, rejects the commit with AfterCommitHookError once the writes stand and are applied, and the callbacks after it never run", async () => {
        const { database } = bindOrmDatabase({ afterCommitHookFailure: "throw" });
        const repository = new NoteRepository();
        const ranCallbacks: string[] = [];
        const callbackFailure = new Error("the first callback's own failure");

        const refusal = await runInTestRequestScope(async () =>
        {
            const note = repository.make({ body: "first" });

            repository.stage(note);
            database.engine.afterCommit(() =>
            {
                throw callbackFailure;
            });
            database.engine.afterCommit(() =>
            {
                ranCallbacks.push("the second callback");
            });

            const commitRefusal = await FailureCapture.rejection(async () => await database.engine.commit(), AfterCommitHookError);

            expect(repository.persisted(note).id).toBe(101);

            return commitRefusal;
        });

        expect([refusal.connectionName, refusal.hookPosition, refusal.cause]).toEqual(["primary", 1, callbackFailure]);
        expect(ranCallbacks).toEqual([]);
        expect(database.writeStatements()).toEqual(['insert into "notes" ("body") values ($1) returning "notes"."id" as "c0", "notes"."body" as "c1"']);
    });
});
