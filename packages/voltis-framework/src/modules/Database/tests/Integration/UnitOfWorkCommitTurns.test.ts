import { afterEach, describe, expect, test } from "bun:test";

import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { TransactionScope } from "#voltis/modules/Database/Transactions/TransactionScope";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { GarbageCollectionProbe } from "#voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { PromiseSettlement } from "#voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";
import type { FakeOrmStatement } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";

/**
 * Which commits of one request scope take turns. Commits of one
 * transaction take turns, and so do commits outside any transaction,
 * each planning once the one before it has written and applied; commits
 * of different transactions never wait for each other.
 *
 * Regression: every commit of a scope took one turn, so a transaction's
 * commit waited in JavaScript behind another transaction's commit, which
 * could be blocked in Postgres on a row lock the first transaction
 * holds. Postgres saw the first transaction as idle, so its deadlock
 * detector could not see the cycle, and both waited until a timeout
 * ended them. A held statement here stands in for the row lock.
 */

const notes = table("notes", { id: idPrimaryKey(), body: text() });
const versionedNotes = table("versioned_notes", { id: idPrimaryKey(), body: text(), version: integer().default(1) }, { versionColumn: true });

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

class VersionedNoteRepository extends TableRepository<typeof versionedNotes>
{
    protected readonly table = versionedNotes;
}

/** Long enough for a commit with nothing to wait for to finish; a commit that waits on a held statement never does. */
const UNBLOCKED_COMMIT_WINDOW_MS = 500;

const boundDatabases: FakeOrmDatabase[] = [];

function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind()
        .hold("notes", [{ id: 1, body: "one" }, { id: 2, body: "two" }])
        .hold("versioned_notes", [{ id: 1, body: "one", version: 1 }]);

    boundDatabases.push(database);

    return database;
}

/** The UPDATE statements sent for `tableName`, in the order they were sent. */
function updatesOf(database: FakeOrmDatabase, tableName: string): readonly FakeOrmStatement[]
{
    return database.statements().filter((statement) => statement.text.startsWith(`update "${tableName}"`));
}

afterEach(async () => {
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("commits of different transactions never wait for each other", () => {
    test("Regression: a transaction's commit finishes while another transaction's commit is held in its write", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const heldWrite = database.holdNextStatementContaining('update "notes"');

        await runInTestRequestScope(async () =>
        {
            const [one, two] = [await repository.findOrFail(1), await repository.findOrFail(2)];
            const held = database.engine.transactional(async () =>
            {
                one.body = "one by the held transaction";
                repository.stage(one);
                await database.engine.commit();
            });

            await heldWrite.reached;

            const beside = database.engine.transactional(async () =>
            {
                two.body = "two by the transaction beside it";
                repository.stage(two);
                await database.engine.commit();
            });
            const besideFinishedWhileHeld = await PromiseSettlement.fulfilledWithin(beside, UNBLOCKED_COMMIT_WINDOW_MS);

            heldWrite.release();
            await Promise.all([held, beside]);

            expect(besideFinishedWhileHeld).toBe(true);
        });

        expect(updatesOf(database, "notes").map((update) => update.parameters[0])).toEqual([
            "one by the held transaction",
            "two by the transaction beside it",
        ]);
    });

    test.each([
        ["a commit outside any transaction finishes while a transaction's commit is held", "transaction", "outside"],
        ["a transaction's commit finishes while a commit outside any transaction is held", "outside", "transaction"],
    ] as const)("%s", async (_description, heldPlace, besidePlace) => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const heldWrite = database.holdNextStatementContaining('update "notes"');
        const commitIn = async (place: "transaction" | "outside", write: () => void): Promise<void> =>
        {
            if (place === "outside")
            {
                write();
                await database.engine.commit();

                return;
            }

            await database.engine.transactional(async () =>
            {
                write();
                await database.engine.commit();
            });
        };

        await runInTestRequestScope(async () =>
        {
            const [one, two] = [await repository.findOrFail(1), await repository.findOrFail(2)];
            const held = commitIn(heldPlace, () =>
            {
                one.body = "one held";
                repository.stage(one);
            });

            await heldWrite.reached;

            const beside = commitIn(besidePlace, () =>
            {
                two.body = "two beside";
                repository.stage(two);
            });
            const besideFinishedWhileHeld = await PromiseSettlement.fulfilledWithin(beside, UNBLOCKED_COMMIT_WINDOW_MS);

            heldWrite.release();
            await Promise.all([held, beside]);

            expect(besideFinishedWhileHeld).toBe(true);
        });
    });
});

describe("a commit's planned writes are its own until it is done with them", () => {
    test("Regression: a write staged outside any transaction is written once when two transactions commit at the same time", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const heldWrite = database.holdNextStatementContaining('update "notes"');

        await runInTestRequestScope(async () =>
        {
            const one = await repository.findOrFail(1);

            one.body = "staged outside";
            repository.stage(one);

            const first = database.engine.transactional(async () =>
            {
                await database.engine.commit();
            });

            await heldWrite.reached;

            // The write is the first commit's while it is held, so this
            // commit has nothing to write.
            const second = database.engine.transactional(async () =>
            {
                await database.engine.commit();
            });

            await second;
            heldWrite.release();
            await first;
        });

        expect(updatesOf(database, "notes").map((update) => update.parameters[0])).toEqual(["staged outside"]);
    });

    test("a commit whose write fails gives its planned writes back, still staged, so a later commit writes them", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const writeFailure = new QueryExecutionError("the server refused the write", { sqlState: "XX000", sql: "update", parameterCount: 2 });

        database.failNextStatementContaining('update "notes"', writeFailure);

        await runInTestRequestScope(async () =>
        {
            const one = await repository.findOrFail(1);

            one.body = "written by the later commit";
            repository.stage(one);

            expect(await FailureCapture.rejection(async () => await database.engine.commit(), QueryExecutionError)).toBe(writeFailure);

            await database.engine.transactional(async () =>
            {
                await database.engine.commit();
            });
        });

        expect(updatesOf(database, "notes").map((update) => update.parameters[0])).toEqual([
            "written by the later commit",
            "written by the later commit",
        ]);
    });
});

describe("commits of one transaction, and commits outside any, take turns", () => {
    // A versioned UPDATE binds the version it expects: a commit that
    // planned before the one ahead of it had applied its write would
    // expect the version that write moved on from.
    test.each(["inside one transaction", "outside any transaction"] as const)("a commit %s plans once the commit ahead of it has written and applied", async (place) => {
        const database = bindDatabase();
        const repository = new VersionedNoteRepository();
        const heldWrite = database.holdNextStatementContaining('update "versioned_notes"');
        const commitBoth = async (): Promise<void> =>
        {
            const note = await repository.findOrFail(1);

            note.body = "first edit";
            repository.stage(note);

            const earlier = database.engine.commit();

            await heldWrite.reached;
            note.body = "second edit";
            repository.stage(note);

            const later = database.engine.commit();
            const laterFinishedWhileHeld = await PromiseSettlement.settledWithin(later, 50);

            heldWrite.release();
            await Promise.all([earlier, later]);

            expect(laterFinishedWhileHeld).toBe(false);
        };

        await runInTestRequestScope(async () =>
        {
            if (place === "outside any transaction")
            {
                await commitBoth();

                return;
            }

            await database.engine.transactional(commitBoth);
        });

        // Each UPDATE binds its body first and the version it expects last.
        const [firstUpdate, secondUpdate] = updatesOf(database, "versioned_notes");

        expect([firstUpdate?.parameters.at(0), firstUpdate?.parameters.at(-1)]).toEqual(["first edit", 1]);
        expect([secondUpdate?.parameters.at(0), secondUpdate?.parameters.at(-1)]).toEqual(["second edit", 2]);
    });

    test("the turns of a transaction that has settled are let go of, so the scope keeps nothing of it", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            // The scope's unit of work, which would hold a leaked turn,
            // lives until the case ends.
            const stillHeld = await GarbageCollectionProbe.earlierRunsStillHeld(async (run) =>
            {
                const captured: { session: WeakRef<object> | null } = { session: null };

                await database.engine.transactional(async () =>
                {
                    const session = TransactionScope.innermostSession();

                    if (session === null)
                    {
                        throw new Error("transactional() ran its work outside a transaction");
                    }

                    captured.session = new WeakRef(session);
                    note.body = `edit ${run}`;
                    repository.stage(note);
                    await database.engine.commit();
                });

                if (captured.session === null)
                {
                    throw new Error("the transaction's work never ran");
                }

                return captured.session;
            });

            expect(stillHeld).toEqual([]);
        });
    }, 20_000);
});
