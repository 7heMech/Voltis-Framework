import { afterEach, describe, expect, test } from "bun:test";

import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { SavepointScopeConflictError } from "@voltis/modules/Database/Errors/SavepointScopeConflictError";
import { SavepointScopeConflict } from "@voltis/modules/Database/Types/SavepointScopeConflict";
import { SerializationFailureError } from "@voltis/modules/Database/Errors/SerializationFailureError";
import { db } from "@voltis/modules/Database/Helpers/db";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { softDeletes } from "@voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { TransactionScope } from "@voltis/modules/Database/Transactions/TransactionScope";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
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
 * the next commit, inside the transaction or after it, and an
 * `unstage()` or `discard()` inside rolled-back work is undone too.
 * Only `commit()` writes; `transactional()` never commits the unit of
 * work itself. A staging belongs to the transaction open on its
 * object's connection, the only one a commit could write it into; a
 * callback names no connection, so it belongs to the innermost one.
 */

const notes = table("notes", { id: idPrimaryKey(), body: text() });

const softNotes = table("soft_notes", { id: idPrimaryKey(), body: text(), ...softDeletes() }, { softDeletes: true });

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

class SoftNoteRepository extends TableRepository<typeof softNotes>
{
    protected readonly table = softNotes;
}

/** What a staging verb's case works with. */
type StagingWorld = {
    readonly database: FakeOrmDatabase;
    readonly notes: NoteRepository;
    readonly softNotes: SoftNoteRepository;
};

/**
 * Every staging verb, each readied on a stored row and handed back as
 * the call that stages its change, with the table that change writes.
 * A restore needs a retired row, so its row is retired, and committed,
 * first.
 */
const STAGING_VERBS: Readonly<Record<string, { readonly tableName: string; readonly ready: (world: StagingWorld) => Promise<() => void> }>> = {
    "stage()": {
        tableName: "notes",
        ready: async (world) =>
        {
            const note = await world.notes.findOrFail(1);

            note.body = "edited";

            return () => world.notes.stage(note);
        },
    },
    "remove()": {
        tableName: "notes",
        ready: async (world) =>
        {
            const note = await world.notes.findOrFail(1);

            return () => world.notes.remove(note);
        },
    },
    "hardDelete()": {
        tableName: "notes",
        ready: async (world) =>
        {
            const note = await world.notes.findOrFail(1);

            return () => world.notes.hardDelete(note);
        },
    },
    "restore()": {
        tableName: "soft_notes",
        ready: async (world) =>
        {
            const softNote = await world.softNotes.findOrFail(1);

            world.softNotes.remove(softNote);
            await world.database.engine.commit();

            return () => world.softNotes.restore(softNote);
        },
    },
};

const boundDatabases: FakeOrmDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

/**
 * A fake holding one note and one soft-deletable note, with an
 * `archive` connection beside `primary`, bound under a logger that
 * captures what the unit of work writes.
 */
function bindNotes(): { readonly database: FakeOrmDatabase; readonly transport: CapturingTransport }
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    const database = FakeOrmDatabase.bind({
        extraConnections: { archive: { driver: "postgres", host: "archive.internal", database: "archive_db", username: "app_user" } },
    })
        .hold("notes", [{ id: 1, body: "first" }])
        .hold("soft_notes", [{ id: 1, body: "live", deleted_at: null }]);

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

/**
 * What `stragglerWork` threw, run by work a nested scope started and did
 * not await, released only once that scope has rolled back — a straggler,
 * which keeps the scope it was started in — inside a transaction that
 * then commits, followed by the request's own commit; `null` if it threw
 * nothing.
 */
async function stragglerOutcomeAfterItsScopeRolledBack(database: FakeOrmDatabase, stragglerWork: () => void): Promise<unknown>
{
    let releaseStraggler: () => void = () => undefined;
    const stragglerMayRun = new Promise<void>((resolve) =>
    {
        releaseStraggler = resolve;
    });
    let straggler: Promise<unknown> = Promise.resolve(null);
    let stragglerOutcome: unknown = null;

    await runInTestRequestScope(async () =>
    {
        await database.engine.transactional(async () =>
        {
            const scopeFailure = new Error("the nested scope fails");
            const nestedFailure = await failureOf(database.engine.transactional(async () =>
            {
                straggler = (async () =>
                {
                    await stragglerMayRun;
                    stragglerWork();
                })().then(() => null, (stragglerFailure: unknown) => stragglerFailure);

                throw scopeFailure;
            }));

            if (nestedFailure !== scopeFailure)
            {
                throw new Error("expected the nested scope to fail with its own failure");
            }

            releaseStraggler();
            stragglerOutcome = await straggler;
        });

        await database.engine.commit();
    });

    return stragglerOutcome;
}

/** A failure a retry may get past: the first attempt's statement meets a serialisation failure. */
function serialisationFailure(): SerializationFailureError
{
    return new SerializationFailureError("could not serialize access", { sqlState: "40001", sql: "select …", parameterCount: 1 });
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

    test("work staged before the transaction is not the transaction's: with no commit inside, it is neither written nor reported at the COMMIT, and waits for the next commit", async () => {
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

    test("staging from a scope that has already rolled back is refused, naming the change, and nothing is staged", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();
        const refusal = await stragglerOutcomeAfterItsScopeRolledBack(database, () =>
        {
            repository.stage(repository.make({ body: "a straggler" }));
        });

        // The journal refuses the undo's registration, before the change,
        // and the message names the change, never the rollback listener
        // the journal registers behind it.
        expect(refusal).toBeInstanceOf(SavepointScopeConflictError);
        expect((refusal as SavepointScopeConflictError).conflict).toBe(SavepointScopeConflict.ScopeEnded);
        expect((refusal as SavepointScopeConflictError).message).toStartWith(
            "An object was staged, removed, restored or unstaged, the staged writes discarded, or an after-commit callback queued, on connection"
        );
        expect((refusal as SavepointScopeConflictError).message).not.toContain("rollback listener");
        expect(database.writeStatements()).toEqual([]);
    });

    test("an after-commit callback queued from a scope that has already rolled back is refused the same way, and never runs", async () => {
        const { database } = bindNotes();
        let calls = 0;
        const refusal = await stragglerOutcomeAfterItsScopeRolledBack(database, () =>
        {
            database.engine.afterCommit(() =>
            {
                calls += 1;
            });
        });

        expect(refusal).toBeInstanceOf(SavepointScopeConflictError);
        expect((refusal as SavepointScopeConflictError).message).toStartWith(
            "An object was staged, removed, restored or unstaged, the staged writes discarded, or an after-commit callback queued,"
        );
        expect(calls).toBe(0);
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

describe("every staging verb inside a transaction belongs to it", () => {
    test.each(Object.entries(STAGING_VERBS))("%s inside work that rolls back is dropped with the work, silently, so the next commit writes nothing of it", async (_verb, { ready }) => {
        const { database, transport } = bindNotes();
        const world: StagingWorld = { database, notes: new NoteRepository(), softNotes: new SoftNoteRepository() };

        await runInTestRequestScope(async () =>
        {
            const stageChange = await ready(world);
            const writesBefore = database.writeStatements().length;

            await failureOf(database.engine.transactional(async () =>
            {
                stageChange();

                throw new Error("the work fails");
            }));
            await database.engine.commit();

            expect(database.writeStatements().length).toBe(writesBefore);
        });

        expect(await transactionEndWarnings(transport)).toEqual([]);
    });

    test.each(Object.entries(STAGING_VERBS))("%s inside a transaction that commits with no commit() inside is dropped at the COMMIT, reported by its table, and never written later", async (_verb, { tableName, ready }) => {
        const { database, transport } = bindNotes();
        const world: StagingWorld = { database, notes: new NoteRepository(), softNotes: new SoftNoteRepository() };

        await runInTestRequestScope(async () =>
        {
            const stageChange = await ready(world);
            const writesBefore = database.writeStatements().length;

            await database.engine.transactional(async () =>
            {
                stageChange();
            });
            await database.engine.commit();

            expect(database.writeStatements().length).toBe(writesBefore);
        });

        expect((await transactionEndWarnings(transport)).map((warning) => warning.context)).toEqual([
            { connection: "primary", droppedWriteCount: 1, droppedWritesByTable: { [tableName]: 1 } },
        ]);
    });
});

describe("a rollback puts back what the work took out of the next commit", () => {
    test("an unstage() inside work that rolls back is undone: the object staged before is staged again, and the next commit writes it", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            note.body = "staged before";
            repository.stage(note);

            await failureOf(database.engine.transactional(async () =>
            {
                repository.unstage(note);

                throw new Error("the work fails");
            }));
            await database.engine.commit();
        });

        expect(database.writeStatements()).toHaveLength(1);
        expect(database.writeStatements()[0]).toContain('update "notes"');
    });

    test("an unstage() inside a transaction that commits sticks: the object is not written, and nothing is reported", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            note.body = "staged before";
            repository.stage(note);

            await database.engine.transactional(async () =>
            {
                repository.unstage(note);
            });
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([]);
        expect(await transactionEndWarnings(transport)).toEqual([]);
    });

    test("a discard() inside work that rolls back is undone: the writes and the callbacks waiting before it come back, and the next commit writes and runs them", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            note.body = "staged before";
            repository.stage(note);
            database.engine.afterCommit(() =>
            {
                ranCallbacks.push("queued before");
            });

            await failureOf(database.engine.transactional(async () =>
            {
                database.engine.discard();

                throw new Error("the work fails");
            }));
            await database.engine.commit();
        });

        expect(database.writeStatements()).toHaveLength(1);
        expect(database.writeStatements()[0]).toContain('update "notes"');
        expect(ranCallbacks).toEqual(["queued before"]);
    });

    test("a discard() inside work that rolls back still drops for good what that work staged and queued: only what waited before comes back", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            note.body = "staged before";
            repository.stage(note);
            database.engine.afterCommit(() =>
            {
                ranCallbacks.push("queued before");
            });

            await failureOf(database.engine.transactional(async () =>
            {
                repository.stage(repository.make({ body: "made inside" }));
                database.engine.afterCommit(() =>
                {
                    ranCallbacks.push("queued inside");
                });
                database.engine.discard();

                throw new Error("the work fails");
            }));
            await database.engine.commit();
        });

        expect(database.writeStatements()).toHaveLength(1);
        expect(database.writeStatements()[0]).toContain('update "notes"');
        expect(ranCallbacks).toEqual(["queued before"]);
    });

    test("a discard() inside a transaction that commits sticks, and is not reported as work left over", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "staged before" }));
            database.engine.afterCommit(() =>
            {
                ranCallbacks.push("queued before");
            });

            await database.engine.transactional(async () =>
            {
                repository.stage(repository.make({ body: "staged inside" }));
                database.engine.discard();
            });
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([]);
        expect(ranCallbacks).toEqual([]);
        expect(await transactionEndWarnings(transport)).toEqual([]);
    });
});

describe("a staging belongs to the transaction on its object's connection", () => {
    test("a write for primary staged inside a transaction on archive is not that transaction's: its COMMIT leaves it staged and reports nothing, and the commit after writes it", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                repository.stage(repository.make({ body: "for primary" }));
            }, { connection: "archive" });

            expect(database.writeStatements()).toEqual([]);

            await database.engine.commit();
        });

        expect(database.writeStatements()).toHaveLength(1);
        expect(database.writeStatements()[0]).toContain('insert into "notes"');
        expect(await transactionEndWarnings(transport)).toEqual([]);
    });

    test("nor does the archive transaction's rollback drop it: like a builder write for another connection, it stands apart from that transaction, and the commit after writes it", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            await failureOf(database.engine.transactional(async () =>
            {
                repository.stage(repository.make({ body: "for primary" }));

                throw new Error("the archive work fails");
            }, { connection: "archive" }));
            await database.engine.commit();
        });

        expect(database.writeStatements()).toHaveLength(1);
        expect(database.writeStatements()[0]).toContain('insert into "notes"');
    });

    test("inside a transaction on primary, a write staged within a transaction opened on archive belongs to the primary one, whose commit() writes it into it", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                await db("archive").transaction(async () =>
                {
                    repository.stage(repository.make({ body: "staged inside the archive block" }));
                });

                expect(database.writeStatements()).toEqual([]);

                await database.engine.commit();
            });
        });

        expect(database.writeStatements()).toHaveLength(1);
        expect(database.writeStatements()[0]).toContain('insert into "notes"');
        expect(await transactionEndWarnings(transport)).toEqual([]);
    });

    test("a discard() inside a transaction on archive is not undone for a write on primary, which that transaction could never take, when the archive work rolls back", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "staged before, for primary" }));

            await failureOf(database.engine.transactional(async () =>
            {
                database.engine.discard();

                throw new Error("the archive work fails");
            }, { connection: "archive" }));
            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([]);
    });

    test("an afterCommit() callback names no connection, so it belongs to the innermost transaction: queued inside one on archive that no commit takes it from, it is dropped at that COMMIT and reported", async () => {
        const { database, transport } = bindNotes();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                database.engine.afterCommit(() =>
                {
                    ranCallbacks.push("queued inside the archive transaction");
                });
            }, { connection: "archive" });
            await database.engine.commit();
        });

        expect(ranCallbacks).toEqual([]);
        expect((await transactionEndWarnings(transport)).map((warning) => warning.context)).toEqual([
            { connection: "archive", droppedCallbackCount: 1 },
        ]);
    });
});

describe("what a commit inside the transaction took", () => {
    test("is not put back by the rollback, even for an object staged before and staged again inside: the commit made the write the transaction's, and the rollback undid it", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            note.body = "staged before";
            repository.stage(note);

            await failureOf(database.engine.transactional(async () =>
            {
                note.body = "staged again inside";
                repository.stage(note);
                await database.engine.commit();

                throw new Error("the work fails after its commit");
            }));

            const writesAfterTheRollback = database.writeStatements().length;

            await database.engine.commit();

            expect(database.writeStatements().length).toBe(writesAfterTheRollback);
        });
    });
});

describe("retries and the drop of uncommitted work", () => {
    test("each attempt of a retried transactional() owns its own staging: the failed attempt's leaves with its rollback, and the attempt that commits reports only its own", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();
        let attemptCount = 0;

        database.failNextStatementContaining('from "notes"', serialisationFailure());

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                attemptCount += 1;
                repository.stage(repository.make({ body: `staged by attempt ${attemptCount}` }));
                await repository.find(2);
            }, { retries: 1 });
            await database.engine.commit();
        });

        expect(attemptCount).toBe(2);
        expect(database.writeStatements()).toEqual([]);
        expect((await transactionEndWarnings(transport)).map((warning) => warning.context)).toEqual([
            { connection: "primary", droppedWriteCount: 1, droppedWritesByTable: { notes: 1 } },
        ]);
    });

    test("one transaction registers one drop of its uncommitted work, however much its work stages and queues", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();
        let registrationCount = 0;

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                const session = TransactionScope.activeSessionFor("primary");

                if (session === null)
                {
                    throw new Error("unreachable: transactional() opens a transaction on primary");
                }

                const registerCommitListener = session.registerCommitListener.bind(session);

                session.registerCommitListener = (listener) =>
                {
                    registrationCount += 1;
                    registerCommitListener(listener);
                };

                for (const body of ["first", "second", "third"])
                {
                    repository.stage(repository.make({ body: body }));
                }

                database.engine.afterCommit(() => undefined);
                database.engine.afterCommit(() => undefined);
                await database.engine.commit();
            });
        });

        expect(registrationCount).toBe(1);
    });
});
