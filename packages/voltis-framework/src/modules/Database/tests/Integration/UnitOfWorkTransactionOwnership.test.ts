import { afterEach, describe, expect, test } from "bun:test";

import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { SavepointScopeConflictError } from "@voltis/modules/Database/Errors/SavepointScopeConflictError";
import { db } from "@voltis/modules/Database/Helpers/db";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInEndingTestRequestScope, runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * A transaction owns what its work stages and queues. A `commit()`
 * inside it writes the staged work into it and hands the callbacks to
 * its COMMIT. What is staged or queued inside it and no commit inside
 * takes is dropped when the COMMIT is sent — acknowledged or lost —
 * and reported, so a later commit never writes it outside the
 * transaction it belongs to; and a rollback drops it silently, the
 * work of a scope released into the rolled-back one included, while
 * an object staged before the scope goes back to the entry it held.
 * Work staged before the transaction began is untouched: it waits for
 * the next commit, inside the transaction or after it. Only `commit()`
 * writes; `transactional()` never commits the unit of work itself.
 */

const notes = table("notes", { id: idPrimaryKey(), body: text() });

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

const boundDatabases: FakeOrmDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

/** A fake holding one note, bound under a logger that captures what the unit of work writes. */
function bindNotes(): { readonly database: FakeOrmDatabase; readonly transport: CapturingTransport }
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    const database = FakeOrmDatabase.bind().hold("notes", [{ id: 1, body: "first" }]);

    boundDatabases.push(database);

    return { database, transport };
}

/** The transaction-end warnings written so far, by their message and context. */
async function transactionEndWarnings(transport: CapturingTransport): Promise<readonly { readonly message: string; readonly context: unknown }[]>
{
    await log().flush();

    return transport.records()
        .filter((record) => record.level === LogLevel.WARN && record.message.startsWith("The transaction on"))
        .map((record) => ({ message: record.message, context: record.context }));
}

/** The request-end warnings written so far, by their context. */
async function requestEndWarnings(transport: CapturingTransport): Promise<readonly unknown[]>
{
    await log().flush();

    return transport.records()
        .filter((record) => record.level === LogLevel.WARN && record.message.startsWith("The unit of work ended"))
        .map((record) => record.context);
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

describe("what a transaction's COMMIT does with work no commit inside it took", () => {
    test("a write staged inside transactional() and never committed there is dropped at the COMMIT, reported by table, and never written by a later commit", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();

        await runInEndingTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                repository.stage(repository.make({ body: "staged inside, never committed" }));
            });

            // The later commit has nothing of the transaction's to write.
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([]);
        expect(await transactionEndWarnings(transport)).toEqual([{
            message: "The transaction on 'primary' committed with 1 staged write that no commit() inside it took, so it was never " +
                "written and is dropped. Call commit() inside transactional() before its work returns.",
            context: { connection: "primary", droppedWriteCount: 1, droppedWritesByTable: { notes: 1 } },
        }]);
        expect(await requestEndWarnings(transport)).toEqual([]);
    });

    test("writes are counted by table, in the plural, and the dropped objects keep their in-memory changes, so staging one again writes it", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            await database.engine.transactional(async () =>
            {
                note.body = "edited inside";
                repository.stage(note);
                repository.stage(repository.make({ body: "made inside" }));
            });

            expect(note.body).toBe("edited inside");

            repository.stage(note);
            await database.engine.commit();
        });

        const [warning] = await transactionEndWarnings(transport);

        expect(warning?.message).toStartWith("The transaction on 'primary' committed with 2 staged writes that no commit() inside it took, so they were never written and are dropped.");
        expect(warning?.context).toEqual({ connection: "primary", droppedWriteCount: 2, droppedWritesByTable: { notes: 2 } });
        expect(database.writeStatements()).toHaveLength(1);
        expect(database.writeStatements()[0]).toContain('update "notes"');
    });

    test("a callback queued inside and never followed by a commit is dropped at the COMMIT and reported, and never runs at a later commit", async () => {
        const { database, transport } = bindNotes();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                database.engine.afterCommit(() =>
                {
                    ranCallbacks.push("queued inside, never committed");
                });
            });

            await database.engine.commit();
        });

        expect(ranCallbacks).toEqual([]);
        expect(await transactionEndWarnings(transport)).toEqual([{
            message: "The transaction on 'primary' committed with 1 after-commit callback queued inside it that no commit() inside it " +
                "took, so it never ran and is dropped. Call commit() after queuing a callback, or pass it as transactional()'s " +
                "afterCommit option.",
            context: { connection: "primary", droppedCallbackCount: 1 },
        }]);
    });

    test("a commit inside the transaction takes what was staged and queued before it: written into the transaction, callbacks run at its COMMIT, nothing reported", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                repository.stage(repository.make({ body: "committed inside" }));
                database.engine.afterCommit(() =>
                {
                    ranCallbacks.push("handed to the COMMIT");
                });
                await database.engine.commit();
            });
        });

        expect(database.writeStatements()).toHaveLength(1);
        expect(ranCallbacks).toEqual(["handed to the COMMIT"]);
        expect(await transactionEndWarnings(transport)).toEqual([]);
    });

    test("discard() inside the transaction drops its staged work and callbacks on purpose, so the COMMIT reports nothing", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                repository.stage(repository.make({ body: "discarded" }));
                database.engine.afterCommit(() => undefined);
                database.engine.discard();
            });
        });

        expect(await transactionEndWarnings(transport)).toEqual([]);
    });

    test("work staged before the transaction is not the transaction's: a commit inside writes it, and with none inside it waits for the next commit, unreported", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "staged before" }));

            await database.engine.transactional(async () =>
            {
                // Nothing committed inside.
            });

            expect(database.writeStatements()).toEqual([]);
            expect(await transactionEndWarnings(transport)).toEqual([]);

            await database.engine.commit();
        });

        expect(database.writeStatements()).toHaveLength(1);
    });

    test("a plain db().transaction() owns its staged work the same way, since the ownership is the transaction's", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            await db().transaction(async () =>
            {
                repository.stage(repository.make({ body: "staged in a plain transaction" }));
            });

            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([]);
        expect((await transactionEndWarnings(transport)).map((warning) => warning.context)).toEqual([
            { connection: "primary", droppedWriteCount: 1, droppedWritesByTable: { notes: 1 } },
        ]);
    });

    test("a COMMIT sent and lost ends the transaction too: what no commit inside took is dropped and reported as lost, never written later", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();

        database.failNextStatementContaining("commit", new ConnectionLostError("the fake database", "lost while committing"));

        await runInTestRequestScope(async () =>
        {
            const failure = await failureOf(database.engine.transactional(async () =>
            {
                repository.stage(repository.make({ body: "committed inside" }));
                await database.engine.commit();
                repository.stage(repository.make({ body: "staged after the last commit" }));
                database.engine.afterCommit(() => undefined);
            }));

            expect(failure).toBeInstanceOf(ConnectionLostError);

            await database.engine.commit();
        });

        // The one INSERT is the committed one; the write staged after it
        // was never sent, and the later commit does not send it either.
        expect(database.writeStatements()).toHaveLength(1);

        const warnings = await transactionEndWarnings(transport);

        expect(warnings.map((warning) => warning.context)).toEqual([
            { connection: "primary", droppedWriteCount: 1, droppedWritesByTable: { notes: 1 } },
            { connection: "primary", droppedCallbackCount: 1 },
        ]);
        expect(warnings[0]?.message).toStartWith("The transaction on 'primary' ended with its COMMIT lost with 1 staged write");
    });
});

describe("what a rollback does with work staged inside the rolled-back scope", () => {
    test("a transaction that rolls back drops what was staged and queued inside it, silently, so a later commit writes nothing of it", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();
        const ranCallbacks: string[] = [];

        await runInEndingTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            const failure = await failureOf(database.engine.transactional(async () =>
            {
                note.body = "edited inside the failed transaction";
                repository.stage(note);
                repository.stage(repository.make({ body: "made inside the failed transaction" }));
                database.engine.afterCommit(() =>
                {
                    ranCallbacks.push("queued inside the failed transaction");
                });

                throw new Error("the work fails");
            }));

            expect((failure as Error).message).toBe("the work fails");

            // The gap this closes: the handler carries on and commits.
            await database.engine.commit();

            // The in-memory edit stays, as discard() leaves one: the
            // object is reported as changed but never staged at the end.
            expect(note.body).toBe("edited inside the failed transaction");
        });

        expect(database.writeStatements()).toEqual([]);
        expect(ranCallbacks).toEqual([]);
        expect(await transactionEndWarnings(transport)).toEqual([]);
        expect(await requestEndWarnings(transport)).toEqual([{ changedObjectCount: 1, changedObjectsByTable: { notes: 1 } }]);
    });

    test("a nested scope that rolls back drops its own staging, keeps what was staged outside it, and puts back the entry an object held before it", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            await database.engine.transactional(async () =>
            {
                note.body = "staged in the outer scope";
                repository.stage(note);
                repository.stage(repository.make({ body: "made in the outer scope" }));

                await failureOf(database.engine.transactional(async () =>
                {
                    note.body = "staged again in the nested scope";
                    repository.stage(note);
                    repository.stage(repository.make({ body: "made in the nested scope" }));

                    throw new Error("the nested work fails");
                }));

                await database.engine.commit();
            });
        });

        // The outer scope's two writes: the note, with the body it holds
        // now, and the row made outside the nested scope.
        expect(database.writeStatements()).toHaveLength(2);
        expect(database.statements().filter((statement) => statement.text.startsWith("update")).map((statement) => statement.parameters[0])).toEqual(["staged again in the nested scope"]);
        expect(database.statements().filter((statement) => statement.text.startsWith("insert")).map((statement) => statement.parameters[0])).toEqual(["made in the outer scope"]);
    });

    test("a scope released into one that then rolls back loses its staging with it", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                await failureOf(database.engine.transactional(async () =>
                {
                    await database.engine.transactional(async () =>
                    {
                        repository.stage(repository.make({ body: "made in a scope that releases" }));
                    });

                    throw new Error("the scope around it fails");
                }));

                await database.engine.commit();
            });
        });

        expect(database.writeStatements()).toEqual([]);
    });

    test("an object staged again after its rolled-back staging is written by the next commit, as the rollback dropped only the entry", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            await failureOf(database.engine.transactional(async () =>
            {
                note.body = "edited";
                repository.stage(note);

                throw new Error("the work fails");
            }));

            repository.stage(note);
            await database.engine.commit();
        });

        expect(database.writeStatements()).toHaveLength(1);
        expect(database.writeStatements()[0]).toContain('update "notes"');
    });

    test("staging from a scope that has already rolled back is refused, and nothing is staged", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();
        let lateStaging: () => void = () => undefined;

        await runInTestRequestScope(async () =>
        {
            await failureOf(database.engine.transactional(async () =>
            {
                await failureOf(database.engine.transactional(async () =>
                {
                    lateStaging = () => repository.stage(repository.make({ body: "a straggler" }));

                    throw new Error("the nested scope fails");
                }));

                // The nested scope is rolled back; its work stages nothing now:
                // the journal refuses the undo's registration, before the change.
                expect(FailureCapture.thrown(() => lateStaging())).toBeInstanceOf(SavepointScopeConflictError);

                throw new Error("the outer work fails too");
            }));

            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([]);
    });
});

describe("the ownership holds across the request's end", () => {
    test("what the transaction dropped is not reported again when the request ends, and nothing of it is left staged", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();

        await runInEndingTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                repository.stage(repository.make({ body: "dropped at the COMMIT" }));
                database.engine.afterCommit(() => undefined);
            });
        });

        expect((await transactionEndWarnings(transport)).map((warning) => warning.context)).toEqual([
            { connection: "primary", droppedWriteCount: 1, droppedWritesByTable: { notes: 1 } },
            { connection: "primary", droppedCallbackCount: 1 },
        ]);
        expect(await requestEndWarnings(transport)).toEqual([]);
        expect(database.writeStatements()).toEqual([]);
    });

    test("a transaction's commit listener does nothing once the request scope has ended: a nested scope's transaction committing after the scope ended reports nothing", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                await runInEndingTestRequestScope(async () =>
                {
                    repository.stage(repository.make({ body: "staged by a nested scope that ends first" }));
                });
            });
        });

        // The nested scope's own end reported the write it never committed;
        // the transaction's COMMIT, after that end, had nothing to sweep.
        expect(await transactionEndWarnings(transport)).toEqual([]);
        expect(await requestEndWarnings(transport)).toEqual([{ stagedWriteCount: 1, stagedWritesByTable: { notes: 1 } }]);
    });
});
