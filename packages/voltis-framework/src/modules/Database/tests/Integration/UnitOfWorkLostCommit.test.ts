import { afterEach, describe, expect, test } from "bun:test";

import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * A commit whose connection is lost. Whether its writes stand decides
 * what the unit of work does:
 *
 * - **Unknown** — a COMMIT sent whose answer was lost, or a lone
 *   statement lost: the writes may stand, so the unit of work tracks
 *   the inserted objects whose rows came back as stored, clears the
 *   commit's staged writes so a retried `commit()` writes nothing twice,
 *   drops its callbacks, and warns with the counts.
 * - **Certainly rolled back** — a statement lost before the COMMIT, or a
 *   COMMIT never sent because the driver announced the connection's
 *   death first: nothing was applied, the staged writes stay, and the
 *   callbacks wait for the next commit.
 * - **Inside an ambient transaction** — a flush applied what it wrote
 *   when it released, and the transaction's COMMIT, sent and lost,
 *   leaves that applied: its journal is dropped unrun.
 *
 * In every case `ConnectionLostError` reaches the caller.
 */

const notes = table("notes", { id: idPrimaryKey(), body: text() });
const labels = table("labels", { id: idPrimaryKey(), name: text() });

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

class LabelRepository extends TableRepository<typeof labels>
{
    protected readonly table = labels;
}

const boundDatabases: FakeOrmDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

/** A fresh fake per case, holding note 1, logging to a capture. */
function bindDatabase(): { readonly database: FakeOrmDatabase; readonly transport: CapturingTransport }
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    const database = FakeOrmDatabase.bind().hold("notes", [{ id: 1, body: "As loaded" }]);

    boundDatabases.push(database);

    return { database: database, transport: transport };
}

function connectionLoss(): ConnectionLostError
{
    return new ConnectionLostError("the fake database", "the connection dropped");
}

/** The warnings logged so far, by message and context. */
async function loggedWarnings(transport: CapturingTransport): Promise<readonly { readonly message: string; readonly context: unknown }[]>
{
    await log().flush();

    return transport.records()
        .filter((record) => record.level === LogLevel.WARN)
        .map((record) => ({ message: record.message, context: record.context }));
}

/** Every statement a case sent after its reads, by its text. */
function writesAndTransactionsOf(database: FakeOrmDatabase): readonly string[]
{
    return database.statements()
        .map((statement) => statement.text)
        .filter((statementText) => statementText.startsWith("select ") === false);
}

const NOTE_INSERT = 'insert into "notes" ("body") values ($1) returning "notes"."id" as "c0", "notes"."body" as "c1"';
const LABEL_INSERT = 'insert into "labels" ("name") values ($1) returning "labels"."id" as "c0", "labels"."name" as "c1"';
const NOTE_UPDATE = 'update "notes" set "body" = $1 where "notes"."id" = $2';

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

describe("a commit whose outcome is unknown", () => {
    test("a COMMIT sent and lost: the inserted objects whose rows came back are tracked as stored, an updated object stays as it was, the staged writes are cleared, the callbacks dropped, and a retried commit() writes nothing", async () => {
        const { database, transport } = bindDatabase();
        const repository = new NoteRepository();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            const loadedNote = await repository.findOrFail(1);
            const firstNote = repository.make({ body: "first" });
            const secondNote = repository.make({ body: "second" });

            loadedNote.body = "Edited";
            repository.stage(loadedNote);
            repository.stage(firstNote);
            repository.stage(secondNote);
            database.engine.afterCommit(() =>
            {
                ranCallbacks.push("after the lost commit");
            });
            database.failNextStatementContaining("commit", connectionLoss());

            await FailureCapture.rejection(async () => await database.engine.commit(), ConnectionLostError);

            expect([firstNote, secondNote].map((newNote) => [(newNote as { id?: number }).id, database.engine.isTracked(newNote)])).toEqual([[101, true], [102, true]]);

            const statementsAfterTheLoss = database.statements().length;

            await database.engine.commit();

            expect(database.statements().length).toBe(statementsAfterTheLoss);

            // The updated object stays as it was, so staging it again
            // writes its change again: harmless if the first one stood.
            repository.stage(loadedNote);
            await database.engine.commit();
        });

        expect(ranCallbacks).toEqual([]);
        expect(writesAndTransactionsOf(database)).toEqual(["begin", NOTE_INSERT, NOTE_INSERT, NOTE_UPDATE, "commit", NOTE_UPDATE]);
        expect((await loggedWarnings(transport)).filter((warning) => warning.message.startsWith("commit() lost its connection"))).toEqual([{
            message: "commit() lost its connection on 'primary' after its writes were sent, so whether they stand is unknown. Its 3 staged write(s) are cleared, so a retried commit() writes nothing twice; 2 inserted object(s) are tracked as stored, so one that never landed fails with StaleEntityError on its next update; 1 afterCommit callback(s) and 0 event(s) were dropped.",
            context: { connection: "primary", stagedWriteCount: 3, trackedInsertCount: 2, droppedCallbackCount: 1, droppedEventCount: 0 },
        }]);
    });

    test("a lone statement lost: it may or may not have run, so its staged write is cleared and its callbacks dropped, and nothing is tracked, since no row came back", async () => {
        const { database, transport } = bindDatabase();
        const repository = new NoteRepository();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            const newNote = repository.make({ body: "first" });

            repository.stage(newNote);
            database.engine.afterCommit(() =>
            {
                ranCallbacks.push("after the lost statement");
            });
            database.failNextStatementContaining('insert into "notes"', connectionLoss());

            await FailureCapture.rejection(async () => await database.engine.commit(), ConnectionLostError);

            expect([Object.hasOwn(newNote, "id"), database.engine.isTracked(newNote)]).toEqual([false, false]);

            await database.engine.commit();
        });

        expect(ranCallbacks).toEqual([]);
        expect(writesAndTransactionsOf(database)).toEqual([NOTE_INSERT]);
        expect((await loggedWarnings(transport)).map((warning) => warning.context)).toEqual([
            { connection: "primary", stagedWriteCount: 1, trackedInsertCount: 0, droppedCallbackCount: 1, droppedEventCount: 0 },
        ]);
    });
});

describe("a commit that certainly rolled back", () => {
    test("a statement lost before the COMMIT: nothing is applied, the staged writes stay and the callbacks wait, so the next commit writes and runs them", async () => {
        const { database, transport } = bindDatabase();
        const noteRepository = new NoteRepository();
        const labelRepository = new LabelRepository();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            const newNote = noteRepository.make({ body: "first" });

            noteRepository.stage(newNote);
            labelRepository.stage(labelRepository.make({ name: "urgent" }));
            database.engine.afterCommit(() =>
            {
                ranCallbacks.push("after the commit that stood");
            });
            // The tables are written by name, labels first, so the label's
            // INSERT has run when the note's is lost.
            database.failNextStatementContaining('insert into "notes"', connectionLoss());

            await FailureCapture.rejection(async () => await database.engine.commit(), ConnectionLostError);

            expect([Object.hasOwn(newNote, "id"), database.engine.isTracked(newNote), ranCallbacks]).toEqual([false, false, []]);

            await database.engine.commit();

            expect((newNote as { id?: number }).id).toBe(103);
        });

        expect(ranCallbacks).toEqual(["after the commit that stood"]);
        expect(writesAndTransactionsOf(database)).toEqual(["begin", LABEL_INSERT, NOTE_INSERT, "begin", LABEL_INSERT, NOTE_INSERT, "commit"]);
        expect(await loggedWarnings(transport)).toEqual([]);
    });

    test("a transaction whose BEGIN is lost ran no statement: nothing is applied and the staged writes stay", async () => {
        const { database, transport } = bindDatabase();
        const noteRepository = new NoteRepository();
        const labelRepository = new LabelRepository();

        await runInTestRequestScope(async () =>
        {
            noteRepository.stage(noteRepository.make({ body: "first" }));
            labelRepository.stage(labelRepository.make({ name: "urgent" }));
            database.failNextStatementContaining("begin", connectionLoss());

            await FailureCapture.rejection(async () => await database.engine.commit(), ConnectionLostError);
            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual(["begin", "begin", LABEL_INSERT, NOTE_INSERT, "commit"]);
        expect(await loggedWarnings(transport)).toEqual([]);
    });

    test("a COMMIT never sent, the driver having announced the connection's death first: nothing is applied and the staged writes stay", async () => {
        const { database, transport } = bindDatabase();
        const noteRepository = new NoteRepository();
        const labelRepository = new LabelRepository();

        await runInTestRequestScope(async () =>
        {
            const newNote = noteRepository.make({ body: "first" });

            noteRepository.stage(newNote);
            labelRepository.stage(labelRepository.make({ name: "urgent" }));
            database.whileAnsweringNextStatementContaining('insert into "notes"', () =>
            {
                database.simulateDeathOfOpenConnections();
            });

            await FailureCapture.rejection(async () => await database.engine.commit(), ConnectionLostError);

            expect(database.engine.isTracked(newNote)).toBe(false);

            await database.engine.commit();
        });

        expect(writesAndTransactionsOf(database)).toEqual(["begin", LABEL_INSERT, NOTE_INSERT, "begin", LABEL_INSERT, NOTE_INSERT, "commit"]);
        expect((await loggedWarnings(transport)).filter((warning) => warning.message.startsWith("commit() lost its connection"))).toEqual([]);
    });
});

describe("an ambient transaction whose COMMIT is lost after a flush", () => {
    test("what the flush applied stays applied, its journal dropped unrun; ConnectionLostError reaches the caller, and the next commit() inserts nothing again", async () => {
        const { database } = bindDatabase();
        const repository = new NoteRepository();
        const ranCallbacks: string[] = [];

        await runInTestRequestScope(async () =>
        {
            const loadedNote = await repository.findOrFail(1);
            const newNote = repository.make({ body: "first" });

            await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                loadedNote.body = "Edited";
                repository.stage(loadedNote);
                repository.stage(newNote);
                database.engine.afterCommit(() =>
                {
                    ranCallbacks.push("after the transaction's COMMIT");
                });
                await database.engine.commit();
                database.failNextStatementContaining("commit", connectionLoss());
            }), ConnectionLostError);

            expect([(newNote as { id?: number }).id, database.engine.isTracked(newNote)]).toEqual([101, true]);

            const statementsAfterTheLoss = database.statements().length;

            // The flush cleared its staged writes, and the updated
            // object's snapshot is what it wrote, so neither writes again.
            repository.stage(loadedNote);
            repository.stage(newNote);
            await database.engine.commit();

            expect(database.statements().length).toBe(statementsAfterTheLoss);
        });

        expect(ranCallbacks).toEqual([]);
    });
});
