import { afterEach, describe, expect, test } from "bun:test";

import { ConnectionLostError } from "#voltis/modules/Database/Errors/ConnectionLostError";
import { SavepointScopeConflictError } from "#voltis/modules/Database/Errors/SavepointScopeConflictError";
import { SavepointScopeConflict } from "#voltis/modules/Database/Types/SavepointScopeConflict";
import { SerializationFailureError } from "#voltis/modules/Database/Errors/SerializationFailureError";
import { TransactionSettledError } from "#voltis/modules/Database/Errors/TransactionSettledError";
import { db } from "#voltis/modules/Database/Helpers/db";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { softDeletes } from "#voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { TransactionScope } from "#voltis/modules/Database/Transactions/TransactionScope";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { BasketRepository } from "#voltis/modules/Testing/Internal/Events/DomainEventTestModel";
import { installCapturingLogger, warningsCapturedBy } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInEndingTestRequestScope, runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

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
 * Work a transaction started and did not await, still running once the
 * transaction has settled, changes the unit of work no more: a staging,
 * `unstage()`, `discard()` or `afterCommit()` that would belong to the
 * transaction is refused, as one from a rolled-back savepoint scope's
 * work is, so a later commit never writes it outside the transaction.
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

const archivedNotes = table("archived_notes", { id: idPrimaryKey(), body: text() }, { connection: "archive" });

class ArchivedNoteRepository extends TableRepository<typeof archivedNotes>
{
    protected readonly table = archivedNotes;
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

/** The warnings for writes a rollback undid, by what a test asserts on: their context. */
async function undoneWriteWarnings(transport: CapturingTransport): Promise<readonly unknown[]>
{
    const warnings = await warningsCapturedBy(transport);

    return warnings
        .filter((warning) => warning.message.includes("staged outside the transaction"))
        .map((warning) => warning.context);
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

/** How a transaction ended. */
type SettledOutcome = "committed" | "rolled back";

/** How a transaction that left work running was opened, and how it ended. */
type SettledTransaction = readonly ["transactional()" | "db().transaction()", SettledOutcome];

const SETTLED_OUTCOMES: readonly SettledOutcome[] = ["committed", "rolled back"];

/** Both ways of opening a transaction, each ending both ways. */
const SETTLED_TRANSACTIONS: readonly SettledTransaction[] = [
    ["transactional()", "committed"],
    ["transactional()", "rolled back"],
    ["db().transaction()", "committed"],
    ["db().transaction()", "rolled back"],
];

/** Every staging verb, once after a COMMIT and once after a ROLLBACK. */
const STAGING_VERBS_BY_OUTCOME = Object.entries(STAGING_VERBS).flatMap(([verb, stagingVerb]) =>
    SETTLED_OUTCOMES.map((settledOutcome) => [verb, settledOutcome, stagingVerb] as const)
);

/** What `work` threw, or `null` if it threw nothing. */
function outcomeOf(work: () => void): unknown
{
    try
    {
        work();

        return null;
    }
    catch (failure)
    {
        return failure;
    }
}

/**
 * A run of work a transaction starts and does not await, held until the
 * test releases it: started inside the transaction, so it runs in the
 * transaction's scope however late it runs.
 */
class HeldStraggler
{
    private releaseHold: () => void = () => undefined;
    private readonly hold: Promise<void> = new Promise<void>((resolve) =>
    {
        this.releaseHold = resolve;
    });
    private run: Promise<unknown> = Promise.resolve(null);

    /** Starts `stragglerWork`, to run once released; call it inside the transaction. */
    public start(stragglerWork: () => void | Promise<void>): void
    {
        this.run = (async () =>
        {
            await this.hold;
            await stragglerWork();
        })().then(() => null, (stragglerFailure: unknown) => stragglerFailure);
    }

    public release(): void
    {
        this.releaseHold();
    }

    /** What the work threw once released and run, or `null`. */
    public async outcome(): Promise<unknown>
    {
        return await this.run;
    }
}

/**
 * What `stragglerWork` threw, run by work a transaction started and did
 * not await, released only once that transaction has settled —
 * committed, or rolled back by its work's failure — so the work runs in
 * the scope of a transaction that has ended; `null` if it threw
 * nothing. Runs in the calling request scope, which a case commits in
 * afterwards.
 */
async function stragglerOutcomeAfterItsTransactionSettled(
    database: FakeOrmDatabase,
    [opener, settledOutcome]: SettledTransaction,
    stragglerWork: () => void | Promise<void>
): Promise<unknown>
{
    const straggler = new HeldStraggler();
    const workFailure = new Error("the transaction's work fails");
    const work = async (): Promise<void> =>
    {
        straggler.start(stragglerWork);

        if (settledOutcome === "rolled back")
        {
            throw workFailure;
        }
    };
    const transactionFailure = await failureOf(opener === "transactional()" ? database.engine.transactional(work) : db().transaction(work));

    if (transactionFailure !== (settledOutcome === "rolled back" ? workFailure : null))
    {
        throw new Error(`expected the transaction to have ${settledOutcome}`);
    }

    straggler.release();

    return await straggler.outcome();
}

/**
 * Asserts that `refusal` refused a change to the unit of work made by
 * work a transaction on `connectionName` left running, once it had
 * settled as `settledOutcome`: a `TransactionSettledError` naming the
 * change, never a handle.
 */
function expectRefusedAsLeftOverWork(refusal: unknown, settledOutcome: SettledOutcome, connectionName: string = "primary"): void
{
    expect(refusal).toBeInstanceOf(TransactionSettledError);

    const settledError = refusal as TransactionSettledError;

    expect([settledError.work, settledError.settledOutcome, settledError.connectionName]).toEqual(["unit-of-work change", settledOutcome, connectionName]);
    expect(settledError.message).toStartWith(
        "An object was staged, removed, restored or unstaged, the staged writes committed or discarded, or an " +
        `after-commit callback queued, by work the transaction on connection '${connectionName}' started and did not ` +
        `await, after that transaction had settled — it ${settledOutcome}.`
    );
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

describe("a rollback that undoes a write staged outside the transaction warns, since it is not staged again", () => {
    /** What a warning for one write on `notes` carries, on the default connection. */
    const ONE_NOTE_WRITE = { connection: "primary", undoneWriteCount: 1, undoneWritesByTable: { notes: 1 } };

    test("a retried transactional(): the attempt that rolled back warns once, naming the table and never a value, and the attempt that succeeds writes nothing", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();

        database.failNextStatementContaining("commit", new SerializationFailureError(
            "could not serialize access",
            { sqlState: "40001", sql: "commit", parameterCount: 0 }
        ));

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            note.body = "staged before";
            repository.stage(note);

            await database.engine.transactional(async () =>
            {
                await database.engine.commit();
            }, { retries: 1 });
        });

        const warnings = await warningsCapturedBy(transport);
        const undoneWarnings = warnings.filter((warning) => warning.message.includes("staged outside the transaction"));

        expect(undoneWarnings.map((warning) => warning.context)).toEqual([ONE_NOTE_WRITE]);
        expect(undoneWarnings[0]!.message).toBe(
            "A rollback on 'primary' undid 1 write staged outside the transaction, which a commit() inside it had taken. " +
            "It is no longer staged, so a retried attempt does not write it, and nothing will until it is staged again. " +
            "Stage writes inside transactional()'s work."
        );
        expect(undoneWarnings[0]!.message).not.toContain("staged before");
        expect(database.writeStatements()).toHaveLength(1);
    });

    test.each(Object.entries(STAGING_VERBS))("%s staged before a transaction whose commit takes it, then a plain rollback: warns once, naming its table", async (_verb, { tableName, ready }) => {
        const { database, transport } = bindNotes();
        const world: StagingWorld = { database, notes: new NoteRepository(), softNotes: new SoftNoteRepository() };

        await runInTestRequestScope(async () =>
        {
            const stageChange = await ready(world);

            stageChange();

            await failureOf(database.engine.transactional(async () =>
            {
                await database.engine.commit();

                throw new Error("the work fails after its commit");
            }));
        });

        expect(await undoneWriteWarnings(transport)).toEqual([
            { connection: "primary", undoneWriteCount: 1, undoneWritesByTable: { [tableName]: 1 } },
        ]);
    });

    test("a savepoint's rollback warns as well, once, while the COMMIT around it stands", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            note.body = "staged before";
            repository.stage(note);

            await database.engine.transactional(async () =>
            {
                await failureOf(database.engine.transactional(async () =>
                {
                    await database.engine.commit();

                    throw new Error("the nested work fails");
                }));
            });
        });

        expect(await undoneWriteWarnings(transport)).toEqual([ONE_NOTE_WRITE]);
    });

    test("a savepoint released into a transaction that later rolls back warns once, at that rollback", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();
        const warningsReadOnceReleased: (readonly unknown[])[] = [];

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            note.body = "staged before";
            repository.stage(note);

            await failureOf(database.engine.transactional(async () =>
            {
                await database.engine.transactional(async () =>
                {
                    await database.engine.commit();
                });

                warningsReadOnceReleased.push(await undoneWriteWarnings(transport));

                throw new Error("the work fails after the savepoint was released");
            }));
        });

        expect(warningsReadOnceReleased).toEqual([[]]);
        expect(await undoneWriteWarnings(transport)).toEqual([ONE_NOTE_WRITE]);
    });

    test("two writes on two tables are counted by table, and read in the plural", async () => {
        const { database, transport } = bindNotes();
        const notes = new NoteRepository();
        const softNotes = new SoftNoteRepository();

        await runInTestRequestScope(async () =>
        {
            notes.stage(notes.make({ body: "first" }));
            notes.stage(notes.make({ body: "second" }));
            softNotes.stage(softNotes.make({ body: "third" }));

            await failureOf(database.engine.transactional(async () =>
            {
                await database.engine.commit();

                throw new Error("the work fails after its commit");
            }));
        });

        const warnings = (await warningsCapturedBy(transport)).filter((warning) => warning.message.includes("staged outside the transaction"));

        expect(warnings.map((warning) => warning.context)).toEqual([
            { connection: "primary", undoneWriteCount: 3, undoneWritesByTable: { notes: 2, soft_notes: 1 } },
        ]);
        expect(warnings[0]!.message).toContain("undid 3 writes staged outside the transaction");
        expect(warnings[0]!.message).toContain("They are no longer staged, so a retried attempt does not write them, and nothing will until they are staged again.");
    });

    test("it names the connection the writes went through, which need not be the default", async () => {
        const { database, transport } = bindNotes();
        const repository = new ArchivedNoteRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "staged before" }));

            await failureOf(database.engine.transactional(async () =>
            {
                await database.engine.commit();

                throw new Error("the work fails after its commit");
            }, { connection: "archive" }));
        });

        expect(await undoneWriteWarnings(transport)).toEqual([
            { connection: "archive", undoneWriteCount: 1, undoneWritesByTable: { archived_notes: 1 } },
        ]);
    });

    test("a COMMIT that stands warns of nothing, and the write is written", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            note.body = "staged before";
            repository.stage(note);

            await database.engine.transactional(async () =>
            {
                await database.engine.commit();
            });
        });

        expect(await undoneWriteWarnings(transport)).toEqual([]);
        expect(database.writeStatements()).toHaveLength(1);
    });

    test("work that stages inside the transaction warns of nothing: each retried attempt stages again, and the one that commits writes", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();

        database.failNextStatementContaining("commit", new SerializationFailureError(
            "could not serialize access",
            { sqlState: "40001", sql: "commit", parameterCount: 0 }
        ));

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                const note = await repository.findOrFail(1);

                note.body = "staged inside";
                repository.stage(note);
                await database.engine.commit();
            }, { retries: 1 });
        });

        expect(await undoneWriteWarnings(transport)).toEqual([]);
        expect(database.writeStatements()).toHaveLength(2);
    });

    test("an object staged outside with nothing changed, taken beside a write made inside, warns of nothing: its rollback loses nothing", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(await repository.findOrFail(1));

            await failureOf(database.engine.transactional(async () =>
            {
                repository.stage(repository.make({ body: "staged inside" }));
                await database.engine.commit();

                throw new Error("the work fails after its commit");
            }));
        });

        expect(database.writeStatements()).toHaveLength(1);
        expect(await undoneWriteWarnings(transport)).toEqual([]);
    });

    test("an aggregate staged outside whose parts alone changed is a write too: its own row is untouched, but its part's INSERT is undone", async () => {
        const { transport, restore } = installCapturingLogger();

        loggerRestorers.push(restore);

        const database = FakeOrmDatabase.bind()
            .hold("baskets", [{ id: 1, label: "weekly", deleted_at: null }])
            .hold("basket_items", []);

        boundDatabases.push(database);

        await runInTestRequestScope(async () =>
        {
            const repository = new BasketRepository();
            const basket = await repository.findOrFail(1);

            basket.addItem(3);
            repository.stage(basket);

            await failureOf(database.engine.transactional(async () =>
            {
                await database.engine.commit();

                throw new Error("the work fails after its commit");
            }));
        });

        expect(database.writeStatements().map((statement) => statement.split(" ").slice(0, 3).join(" "))).toEqual(['insert into "basket_items"']);
        expect(await undoneWriteWarnings(transport)).toEqual([
            { connection: "primary", undoneWriteCount: 1, undoneWritesByTable: { baskets: 1 } },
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

describe("what work a settled transaction started and did not await may change", () => {
    test.each(SETTLED_TRANSACTIONS)("a write it stages once a transaction opened with %s has %s is refused before it is staged, while a write staged before the transaction waits for the next commit, which writes it alone", async (opener, settledOutcome) => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();

        await runInEndingTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "staged before the transaction" }));

            const refusal = await stragglerOutcomeAfterItsTransactionSettled(database, [opener, settledOutcome], () =>
            {
                repository.stage(repository.make({ body: "staged by left-over work" }));
            });

            expectRefusedAsLeftOverWork(refusal, settledOutcome);

            // The gap this closes: the request commits again later.
            await database.engine.commit();
        });

        expect(database.insertedRowsSoFar().map((insertedRow) => insertedRow.cells.get("body"))).toEqual(["staged before the transaction"]);
        expect(await transactionEndWarnings(transport)).toEqual([]);
        expect(await requestEndWarnings(transport)).toEqual([]);
    });

    test.each(SETTLED_TRANSACTIONS)("an after-commit callback it queues once a transaction opened with %s has %s is refused and never runs, while one queued before the transaction runs at the next commit", async (opener, settledOutcome) => {
        const { database } = bindNotes();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            database.engine.afterCommit(() =>
            {
                ranCallbacks.push("queued before the transaction");
            });

            const refusal = await stragglerOutcomeAfterItsTransactionSettled(database, [opener, settledOutcome], () =>
            {
                database.engine.afterCommit(() =>
                {
                    ranCallbacks.push("queued by left-over work");
                });
            });

            expectRefusedAsLeftOverWork(refusal, settledOutcome);

            await database.engine.commit();
        });

        expect(ranCallbacks).toEqual(["queued before the transaction"]);
    });

    test.each(STAGING_VERBS_BY_OUTCOME)("%s from such work, once its transaction has %s, is refused before anything is staged, so the next commit writes nothing of it", async (_verb, settledOutcome, { ready }) => {
        const { database } = bindNotes();
        const world: StagingWorld = { database, notes: new NoteRepository(), softNotes: new SoftNoteRepository() };

        await runInTestRequestScope(async () =>
        {
            const stageChange = await ready(world);
            const writesBefore = database.writeStatements().length;
            const refusal = await stragglerOutcomeAfterItsTransactionSettled(database, ["transactional()", settledOutcome], stageChange);

            expectRefusedAsLeftOverWork(refusal, settledOutcome);

            await database.engine.commit();

            expect(database.writeStatements().length).toBe(writesBefore);
        });
    });

    test.each([...SETTLED_OUTCOMES])("unstage() from such work, once its transaction has %s, is refused, so an object staged before the transaction stays staged and the next commit writes it", async (settledOutcome) => {
        const { database } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            note.body = "staged before the transaction";
            repository.stage(note);

            const refusal = await stragglerOutcomeAfterItsTransactionSettled(database, ["transactional()", settledOutcome], () =>
            {
                repository.unstage(note);
            });

            expectRefusedAsLeftOverWork(refusal, settledOutcome);

            await database.engine.commit();
        });

        expect(database.writeStatements()).toHaveLength(1);
        expect(database.writeStatements()[0]).toContain('update "notes"');
    });

    test.each([...SETTLED_OUTCOMES])("discard() from such work, once its transaction has %s, is refused for a write staged before the transaction on its connection, which the next commit writes", async (settledOutcome) => {
        const { database } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "staged before the transaction" }));

            const refusal = await stragglerOutcomeAfterItsTransactionSettled(database, ["transactional()", settledOutcome], () =>
            {
                database.engine.discard();
            });

            expectRefusedAsLeftOverWork(refusal, settledOutcome);

            await database.engine.commit();
        });

        expect(database.insertedRowsSoFar().map((insertedRow) => insertedRow.cells.get("body"))).toEqual(["staged before the transaction"]);
    });

    test.each([...SETTLED_OUTCOMES])("discard() from such work, once its transaction has %s, is refused for a callback queued before the transaction too, with nothing staged, and the next commit runs it", async (settledOutcome) => {
        const { database } = bindNotes();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            database.engine.afterCommit(() =>
            {
                ranCallbacks.push("queued before the transaction");
            });

            const refusal = await stragglerOutcomeAfterItsTransactionSettled(database, ["transactional()", settledOutcome], () =>
            {
                database.engine.discard();
            });

            expectRefusedAsLeftOverWork(refusal, settledOutcome);

            await database.engine.commit();
        });

        expect(ranCallbacks).toEqual(["queued before the transaction"]);
    });

    test("discard() from such work that finds both a write and a callback is refused and drops neither: the next commit writes the one and runs the other", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "staged before the transaction" }));
            database.engine.afterCommit(() =>
            {
                ranCallbacks.push("queued before the transaction");
            });

            const refusal = await stragglerOutcomeAfterItsTransactionSettled(database, ["transactional()", "committed"], () =>
            {
                database.engine.discard();
            });

            expectRefusedAsLeftOverWork(refusal, "committed");

            await database.engine.commit();
        });

        expect(database.insertedRowsSoFar().map((insertedRow) => insertedRow.cells.get("body"))).toEqual(["staged before the transaction"]);
        expect(ranCallbacks).toEqual(["queued before the transaction"]);
    });

    test("work released while the transaction's COMMIT is answered is refused too", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();
        const straggler = new HeldStraggler();

        database.whileAnsweringNextStatementContaining("commit", () =>
        {
            straggler.release();
        });

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                straggler.start(() =>
                {
                    repository.stage(repository.make({ body: "staged while the COMMIT is answered" }));
                });
            });

            expectRefusedAsLeftOverWork(await straggler.outcome(), "committed");

            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([]);
    });

    test("the refusal holds from the moment the transaction begins to settle: work released while a statement queued ahead of its COMMIT is answered, before the COMMIT is sent, is refused", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();
        const straggler = new HeldStraggler();
        const whenReleased: { commitSent: boolean | null } = { commitSent: null };
        let queuedRead: Promise<unknown> = Promise.resolve(null);

        database.whileAnsweringNextStatementContaining('where "notes"."id" = $1', () =>
        {
            whenReleased.commitSent = database.statements().some((statement) => statement.text.startsWith("commit"));
            straggler.release();
        });

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                // Started and not awaited, so the transaction begins to
                // settle with the read still queued ahead of its COMMIT.
                // Its rows come back after that, so the read is refused.
                queuedRead = failureOf(repository.find(1));
                straggler.start(() =>
                {
                    repository.stage(repository.make({ body: "staged before the COMMIT is sent" }));
                });
            });

            expect((await queuedRead as TransactionSettledError).work).toBe("tracked read");
            expectRefusedAsLeftOverWork(await straggler.outcome(), "committed");

            await database.engine.commit();
        });

        expect(whenReleased.commitSent).toBe(false);
        expect(database.writeStatements()).toEqual([]);
    });

    test("work a rolled-back nested scope left running, released once the whole transaction has settled, is refused as the settled transaction's: the transaction's end outranks the scope's", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();
        const straggler = new HeldStraggler();

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                await failureOf(database.engine.transactional(async () =>
                {
                    straggler.start(() =>
                    {
                        repository.stage(repository.make({ body: "a nested scope's straggler" }));
                    });

                    throw new Error("the nested scope fails");
                }));
            });

            straggler.release();
            expectRefusedAsLeftOverWork(await straggler.outcome(), "committed");

            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([]);
    });

    test("a refused discard() leaves no undo behind, even for a write it found belonging to a transaction still open: once a commit there takes the write and that transaction rolls back, the write stays taken", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();
        const straggler = new HeldStraggler();
        let stragglerOutcome: unknown = null;

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            note.body = "staged before the transactions";
            repository.stage(note);
            database.engine.afterCommit(() => undefined);

            await failureOf(database.engine.transactional(async () =>
            {
                await database.engine.transactional(async () =>
                {
                    // The write belongs to the open primary transaction; the
                    // callback to the innermost one, this archive transaction.
                    straggler.start(() =>
                    {
                        database.engine.discard();
                    });
                }, { connection: "archive" });

                straggler.release();
                stragglerOutcome = await straggler.outcome();

                await database.engine.commit();

                throw new Error("the primary work fails after its commit");
            }));

            const writesAfterTheRollback = database.writeStatements().length;

            await database.engine.commit();

            expect(database.writeStatements().length).toBe(writesAfterTheRollback);
        });

        expectRefusedAsLeftOverWork(stragglerOutcome, "committed", "archive");
        expect(database.writeStatements()).toHaveLength(1);
    });

    test("work a failed attempt of a retried transactional() left running is refused once that attempt has rolled back, so the attempt that commits writes only its own staging", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();
        const straggler = new HeldStraggler();
        let attemptCount = 0;
        let stragglerOutcome: unknown = null;

        database.failNextStatementContaining('from "notes"', serialisationFailure());

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                attemptCount += 1;

                if (attemptCount === 1)
                {
                    straggler.start(() =>
                    {
                        repository.stage(repository.make({ body: "staged by the failed attempt's left-over work" }));
                    });

                    // Fails with a serialisation failure, so the attempt rolls back and is retried.
                    await repository.find(2);

                    return;
                }

                straggler.release();
                stragglerOutcome = await straggler.outcome();

                repository.stage(repository.make({ body: "staged by the attempt that commits" }));
                await database.engine.commit();
            }, { retries: 1 });
        });

        expect(attemptCount).toBe(2);
        expectRefusedAsLeftOverWork(stragglerOutcome, "rolled back");
        expect(database.insertedRowsSoFar().map((insertedRow) => insertedRow.cells.get("body"))).toEqual(["staged by the attempt that commits"]);
    });

    test("inside a transaction still open on primary, work a settled archive transaction left running may still stage a primary write, which belongs to the open transaction, while its archive write and its callback are refused", async () => {
        const { database } = bindNotes();
        const notesRepository = new NoteRepository();
        const archivedNotesRepository = new ArchivedNoteRepository();
        const straggler = new HeldStraggler();
        const outcomes: unknown[] = [];

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                await database.engine.transactional(async () =>
                {
                    straggler.start(() =>
                    {
                        outcomes.push(
                            outcomeOf(() => notesRepository.stage(notesRepository.make({ body: "for primary" }))),
                            outcomeOf(() => archivedNotesRepository.stage(archivedNotesRepository.make({ body: "for archive" }))),
                            outcomeOf(() => database.engine.afterCommit(() => undefined))
                        );
                    });
                }, { connection: "archive" });

                straggler.release();
                await straggler.outcome();

                // The primary write is the open transaction's, so its commit writes it there.
                await database.engine.commit();
            });
        });

        expect(outcomes[0]).toBe(null);
        expectRefusedAsLeftOverWork(outcomes[1], "committed", "archive");
        expectRefusedAsLeftOverWork(outcomes[2], "committed", "archive");
        expect(database.writeStatements()).toHaveLength(1);
        expect(database.writeStatements()[0]).toContain('insert into "notes"');
    });

    test("such work may open a transaction of its own: what it stages and queues there belongs to that transaction, whose commit writes and runs it", async () => {
        const { database, transport } = bindNotes();
        const repository = new NoteRepository();
        const ranCallbacks: string[] = [];
        const stragglerOutcome = await runInTestRequestScope(async () =>
        {
            const outcome = await stragglerOutcomeAfterItsTransactionSettled(database, ["transactional()", "committed"], async () =>
            {
                await database.engine.transactional(async () =>
                {
                    repository.stage(repository.make({ body: "staged in a transaction of its own" }));
                    database.engine.afterCommit(() =>
                    {
                        ranCallbacks.push("queued in a transaction of its own");
                    });
                    await database.engine.commit();
                });
            });

            await database.engine.commit();

            return outcome;
        });

        expect(stragglerOutcome).toBe(null);
        expect(database.insertedRowsSoFar().map((insertedRow) => insertedRow.cells.get("body"))).toEqual(["staged in a transaction of its own"]);
        expect(ranCallbacks).toEqual(["queued in a transaction of its own"]);
        expect(await transactionEndWarnings(transport)).toEqual([]);
    });

    test("a transaction such work opens again on a connection it had left is the innermost transaction, so a callback queued inside belongs to it, not to a settled transaction entered after the first", async () => {
        const { database } = bindNotes();
        const straggler = new HeldStraggler();
        const ranCallbacks: string[] = [];
        let stragglerOutcome: unknown = null;

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                await database.engine.transactional(async () =>
                {
                    straggler.start(async () =>
                    {
                        await database.engine.transactional(async () =>
                        {
                            database.engine.afterCommit(() =>
                            {
                                ranCallbacks.push("queued in primary, entered again");
                            });
                            await database.engine.commit();
                        });
                    });
                }, { connection: "archive" });
            });

            // Both transactions have settled: the straggler enters primary again.
            straggler.release();
            stragglerOutcome = await straggler.outcome();
        });

        expect(stragglerOutcome).toBe(null);
        expect(ranCallbacks).toEqual(["queued in primary, entered again"]);
    });

    test("inside a transaction such work opens on another connection, a write for the settled transaction's connection is still refused: it would belong to that transaction", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();
        const straggler = new HeldStraggler();
        let stagingRefusal: unknown = null;

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                straggler.start(async () =>
                {
                    await database.engine.transactional(async () =>
                    {
                        stagingRefusal = outcomeOf(() => repository.stage(repository.make({ body: "a primary write staged inside archive" })));
                    }, { connection: "archive" });
                });
            });

            straggler.release();
            await straggler.outcome();

            await database.engine.commit();
        });

        expectRefusedAsLeftOverWork(stagingRefusal, "committed");
        expect(database.writeStatements()).toEqual([]);
    });

    test("inside a transaction such work opens on another connection, a callback it queues belongs to that transaction, the innermost, whose commit runs it", async () => {
        const { database } = bindNotes();
        const archivedNotesRepository = new ArchivedNoteRepository();
        const straggler = new HeldStraggler();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                straggler.start(async () =>
                {
                    await database.engine.transactional(async () =>
                    {
                        database.engine.afterCommit(() =>
                        {
                            ranCallbacks.push("queued inside archive by the primary transaction's left-over work");
                        });
                        archivedNotesRepository.stage(archivedNotesRepository.make({ body: "archived" }));
                        await database.engine.commit();
                    }, { connection: "archive" });
                });
            });

            straggler.release();

            expect(await straggler.outcome()).toBe(null);
        });

        expect(ranCallbacks).toEqual(["queued inside archive by the primary transaction's left-over work"]);
        expect(database.insertedRowsSoFar().map((insertedRow) => insertedRow.cells.get("body"))).toEqual(["archived"]);
    });
});

describe("a commit from code that does not run in a transaction leaves the work staged inside it to that transaction", () => {
    // A sibling started beside transactional() — in a Promise.all, say — runs
    // outside the transaction's async context. Its commit would otherwise plan
    // the entries the transaction's work staged and write them on a pooled
    // connection, where they stand whatever the transaction then does.
    function latch(): { readonly open: () => void; readonly opened: Promise<void> }
    {
        let open: () => void = () => undefined;
        const opened = new Promise<void>((resolve) =>
        {
            open = resolve;
        });

        return { open, opened };
    }

    test("Regression: a sibling's commit writes nothing the transaction's work staged, so a rolled-back write never stands", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const siblingMayCommit = latch();
            const sibling = (async () =>
            {
                await siblingMayCommit.opened;
                await database.engine.commit();
            })();
            const transactionOutcome = await failureOf(database.engine.transactional(async () =>
            {
                const note = await repository.findOrFail(1);

                note.body = "edited inside the transaction";
                repository.stage(note);
                siblingMayCommit.open();
                await sibling;

                expect(database.writeStatements()).toHaveLength(0);

                throw new Error("the work fails after the sibling's commit");
            }));

            expect(transactionOutcome).toBeInstanceOf(Error);
            await database.engine.commit();
        });

        expect(database.writeStatements()).toHaveLength(0);
    });

    test("what was staged outside any transaction is still the sibling's to write, and the transaction's own commit writes what its work staged", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const stagedBefore = repository.make({ body: "staged before the transaction" });
            const siblingMayCommit = latch();

            repository.stage(stagedBefore);

            const sibling = (async () =>
            {
                await siblingMayCommit.opened;
                await database.engine.commit();
            })();

            await database.engine.transactional(async () =>
            {
                repository.stage(repository.make({ body: "staged inside the transaction" }));
                siblingMayCommit.open();
                await sibling;

                expect(database.insertedRowsSoFar().map((insertedRow) => insertedRow.cells.get("body"))).toEqual(["staged before the transaction"]);

                await database.engine.commit();
            });
        });

        expect(database.insertedRowsSoFar().map((insertedRow) => insertedRow.cells.get("body"))).toEqual([
            "staged before the transaction",
            "staged inside the transaction",
        ]);
    });

    test("Regression: a sibling's commit does not run a callback the transaction's work queued, so a callback of rolled-back work never runs", async () => {
        const { database } = bindNotes();
        const callbacksRun: string[] = [];

        await runInTestRequestScope(async () =>
        {
            const siblingMayCommit = latch();
            const sibling = (async () =>
            {
                await siblingMayCommit.opened;
                await database.engine.commit();
            })();

            await failureOf(database.engine.transactional(async () =>
            {
                database.engine.afterCommit(() =>
                {
                    callbacksRun.push("queued inside the transaction");
                });
                siblingMayCommit.open();
                await sibling;

                expect(callbacksRun).toEqual([]);

                throw new Error("the work fails after the sibling's commit");
            }));

            await database.engine.commit();
        });

        expect(callbacksRun).toEqual([]);
    });

    test("a callback queued outside any transaction is still the sibling's commit to run", async () => {
        const { database } = bindNotes();
        const callbacksRun: string[] = [];

        await runInTestRequestScope(async () =>
        {
            const siblingMayCommit = latch();

            database.engine.afterCommit(() =>
            {
                callbacksRun.push("queued outside any transaction");
            });

            const sibling = (async () =>
            {
                await siblingMayCommit.opened;
                await database.engine.commit();
            })();

            await database.engine.transactional(async () =>
            {
                database.engine.afterCommit(() =>
                {
                    callbacksRun.push("queued inside the transaction");
                });
                siblingMayCommit.open();
                await sibling;

                expect(callbacksRun).toEqual(["queued outside any transaction"]);

                await database.engine.commit();
            });
        });

        expect(callbacksRun).toEqual(["queued outside any transaction", "queued inside the transaction"]);
    });
});

describe("a commit from work a settled transaction started and did not await", () => {
    test.each(SETTLED_TRANSACTIONS)("once a transaction opened with %s has %s, is refused before any SQL, so a write staged before the transaction waits for the next commit, which writes it alone", async (opener, settledOutcome) => {
        const { database } = bindNotes();
        const repository = new NoteRepository();
        const writesSeen: number[] = [];

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "staged before the transaction" }));

            const refusal = await stragglerOutcomeAfterItsTransactionSettled(database, [opener, settledOutcome], async () =>
            {
                await database.engine.commit();
            });

            expectRefusedAsLeftOverWork(refusal, settledOutcome);
            writesSeen.push(database.writeStatements().length);

            await database.engine.commit();
        });

        expect(writesSeen).toEqual([0]);
        expect(database.insertedRowsSoFar().map((insertedRow) => insertedRow.cells.get("body"))).toEqual(["staged before the transaction"]);
    });

    test("Regression: released while the transaction rolls back, it is refused, so neither the write nor the callback the transaction's work staged and queued is written or run outside it", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();
        const straggler = new HeldStraggler();
        const ranCallbacks: string[] = [];

        database.whileAnsweringNextStatementContaining("rollback", () =>
        {
            straggler.release();
        });

        await runInTestRequestScope(async () =>
        {
            await failureOf(database.engine.transactional(async () =>
            {
                repository.stage(repository.make({ body: "staged inside the rolled-back transaction" }));
                database.engine.afterCommit(() =>
                {
                    ranCallbacks.push("queued inside the rolled-back transaction");
                });
                straggler.start(async () =>
                {
                    await database.engine.commit();
                });

                throw new Error("the transaction's work fails");
            }));

            expectRefusedAsLeftOverWork(await straggler.outcome(), "rolled back");

            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([]);
        expect(ranCallbacks).toEqual([]);
    });

    test("Regression: work that staged while the transaction was open, and commits once released during the ROLLBACK, is refused, so its write never stands", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();
        const straggler = new HeldStraggler();

        database.whileAnsweringNextStatementContaining("rollback", () =>
        {
            straggler.release();
        });

        await runInTestRequestScope(async () =>
        {
            await failureOf(database.engine.transactional(async () =>
            {
                // Staged at once, before the work fails; committed only once released.
                repository.stage(repository.make({ body: "staged by left-over work while the transaction was open" }));
                straggler.start(async () =>
                {
                    await database.engine.commit();
                });

                throw new Error("the transaction's work fails");
            }));

            expectRefusedAsLeftOverWork(await straggler.outcome(), "rolled back");

            await database.engine.commit();
        });

        expect(database.writeStatements()).toEqual([]);
    });

    test("Regression: released while a COMMIT that the server refuses is answered, it is refused, so the write the transaction's work staged never stands", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();
        const straggler = new HeldStraggler();
        let transactionFailure: unknown = null;

        database.whileAnsweringNextStatementContaining("commit", () =>
        {
            straggler.release();
        });
        database.failNextStatementContaining("commit", serialisationFailure());

        await runInTestRequestScope(async () =>
        {
            transactionFailure = await failureOf(database.engine.transactional(async () =>
            {
                repository.stage(repository.make({ body: "staged inside, its COMMIT refused" }));
                straggler.start(async () =>
                {
                    await database.engine.commit();
                });
            }));

            // Settlement began as a COMMIT, so the refusal names that
            // outcome, though the server's refusal ends it rolled back.
            expectRefusedAsLeftOverWork(await straggler.outcome(), "committed");

            await database.engine.commit();
        });

        expect(transactionFailure).toBeInstanceOf(SerializationFailureError);
        expect(database.writeStatements()).toEqual([]);
    });

    test("Regression: with nothing to write, it is refused while it would hand on a callback queued inside a transaction whose COMMIT the server refuses, so the callback never runs", async () => {
        const { database } = bindNotes();
        const straggler = new HeldStraggler();
        const events: string[] = [];

        database.whileAnsweringNextStatementContaining("commit", () =>
        {
            straggler.release();
        });
        database.failNextStatementContaining("commit", serialisationFailure());

        await runInTestRequestScope(async () =>
        {
            const transactionFailure = await failureOf(database.engine.transactional(async () =>
            {
                database.engine.afterCommit(() =>
                {
                    events.push("the callback queued inside ran");
                });
                straggler.start(async () =>
                {
                    await database.engine.commit();
                });
            }));

            events.push(`the transaction ended with ${transactionFailure instanceof SerializationFailureError ? "a serialisation failure" : "no failure"}`);
            // Settlement began as a COMMIT, so the refusal names that outcome.
            expectRefusedAsLeftOverWork(await straggler.outcome(), "committed");

            await database.engine.commit();
        });

        expect(events).toEqual(["the transaction ended with a serialisation failure"]);
    });

    test("Regression: from a failed attempt of a retried transactional(), it takes nothing the next attempt staged, so that attempt's staging is never written outside it", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();
        const straggler = new HeldStraggler();
        let attemptCount = 0;
        let stragglerOutcome: unknown = null;

        database.failNextStatementContaining('from "notes"', serialisationFailure());

        await runInTestRequestScope(async () =>
        {
            const transactionFailure = await failureOf(database.engine.transactional(async () =>
            {
                attemptCount += 1;

                if (attemptCount === 1)
                {
                    straggler.start(async () =>
                    {
                        await database.engine.commit();
                    });

                    // Fails with a serialisation failure, so the attempt rolls back and is retried.
                    await repository.find(2);

                    return;
                }

                repository.stage(repository.make({ body: "staged by the attempt after the retry" }));
                straggler.release();
                stragglerOutcome = await straggler.outcome();

                throw new Error("the retried attempt fails too");
            }, { retries: 1 }));

            expect((transactionFailure as Error | null)?.message).toBe("the retried attempt fails too");
        });

        expect(attemptCount).toBe(2);
        // Nothing staged outside the next attempt is left to write, so the commit does nothing.
        expect(stragglerOutcome).toBeNull();
        expect(database.writeStatements()).toEqual([]);
    });

    test("inside a transaction it opens on another connection, one writing for the settled transaction's connection is refused as its left-over work, judged by that connection's transaction rather than the innermost", async () => {
        const { database } = bindNotes();
        const repository = new NoteRepository();
        const straggler = new HeldStraggler();
        let commitRefusal: unknown = null;

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ body: "staged before the transactions" }));

            await database.engine.transactional(async () =>
            {
                straggler.start(async () =>
                {
                    await database.engine.transactional(async () =>
                    {
                        commitRefusal = await failureOf(database.engine.commit());
                    }, { connection: "archive" });
                });
            });

            straggler.release();
            await straggler.outcome();

            await database.engine.commit();
        });

        expectRefusedAsLeftOverWork(commitRefusal, "committed");
        expect(database.insertedRowsSoFar().map((insertedRow) => insertedRow.cells.get("body"))).toEqual(["staged before the transactions"]);
    });

    test("one that takes nothing — nothing staged, no callback waiting — changes nothing outside the scope, and is let through", async () => {
        const { database } = bindNotes();
        const stragglerOutcome = await runInTestRequestScope(async () =>
            await stragglerOutcomeAfterItsTransactionSettled(database, ["transactional()", "committed"], async () =>
            {
                await database.engine.commit();
            })
        );

        expect(stragglerOutcome).toBe(null);
        expect(database.writeStatements()).toEqual([]);
    });
});
