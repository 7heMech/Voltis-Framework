import { afterEach, describe, expect, test } from "bun:test";

import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import { EntityNotFoundError } from "@voltis/modules/Database/Errors/EntityNotFoundError";
import { SerializationFailureError } from "@voltis/modules/Database/Errors/SerializationFailureError";
import { TransactionSettledError } from "@voltis/modules/Database/Errors/TransactionSettledError";
import { db } from "@voltis/modules/Database/Helpers/db";
import { belongsTo } from "@voltis/modules/Database/Orm/Helpers/belongsTo";
import { ownsMany } from "@voltis/modules/Database/Orm/Helpers/ownsMany";
import { parts } from "@voltis/modules/Database/Orm/Helpers/parts";
import { relations } from "@voltis/modules/Database/Orm/Helpers/relations";
import { AggregateRepository } from "@voltis/modules/Database/Orm/Repositories/AggregateRepository";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { TransactionScope } from "@voltis/modules/Database/Transactions/TransactionScope";
import { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import { Entity } from "@voltis/modules/Domain/Entity";
import { Identity } from "@voltis/modules/Domain/Identity";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { GarbageCollectionProbe } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInEndingTestRequestScope, runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";
import type { MutableRow } from "@voltis/modules/Database/Orm/Types/MutableRow";
import type { InferInsert } from "@voltis/modules/Database/Schema/Types/InferInsert";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * What a transaction's rollback does to the objects its work loaded,
 * so a retried attempt starts from fresh objects. Every object first
 * loaded through the transaction — by a finder, a query, a relation or
 * an aggregate's parts — leaves the identity map when the transaction
 * rolls back, a retried attempt's included, so the next read of its row
 * builds a new object from what the database holds then. The object
 * keeps its record, as one a `chunk()` walk released does. An object
 * the request held when the transaction began is not let go, and keeps
 * whatever the work changed on it; a COMMIT lets nothing go, one whose
 * answer was lost included; so does a savepoint scope's rollback; and
 * a read of a table on another connection runs outside the transaction,
 * so its object is not the transaction's to let go.
 *
 * The fake answers an UPDATE without changing the rows it holds, so a
 * row read again holds what it held when the case began.
 */

const slowTest = test.skipIf(slowTestsEnabled() === false);

const notes = table("notes", { id: idPrimaryKey(), body: text() });
const users = table("users", { id: idPrimaryKey(), name: text() });
const posts = table("posts", { id: idPrimaryKey(), title: text(), authorId: foreignId((): ReferencedColumn => users.id) });
const archivedNotes = table("archived_notes", { id: idPrimaryKey(), body: text() }, { connection: "archive" });
const codes = table("codes", { code: text().primaryKey(), label: text() });
const baskets = table("baskets", { id: idPrimaryKey(), label: text() });
const basketItems = table("basket_items", {
    id: idPrimaryKey(),
    basketId: foreignId((): ReferencedColumn => baskets.id),
    quantity: integer(),
});

type Note = MutableRow<typeof notes>;
type ArchivedNote = MutableRow<typeof archivedNotes>;
type User = MutableRow<typeof users>;

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

class UserRepository extends TableRepository<typeof users>
{
    protected readonly table = users;
}

class PostRepository extends TableRepository<typeof posts>
{
    protected readonly table = posts;

    public readonly relations = relations(posts, {
        author: belongsTo(users, posts.authorId),
    });
}

class ArchivedNoteRepository extends TableRepository<typeof archivedNotes>
{
    protected readonly table = archivedNotes;
}

class CodeRepository extends TableRepository<typeof codes>
{
    protected readonly table = codes;
}

class BasketItem extends Entity<number>
{
    private quantity: number;

    private constructor(identity: Identity<number>, quantity: number)
    {
        super(identity);
        this.quantity = quantity;
    }

    public static reconstitute(id: number, quantity: number): BasketItem
    {
        return new BasketItem(Identity.of(id), quantity);
    }

    public getQuantity(): number
    {
        return this.quantity;
    }

    public addOne(): void
    {
        this.quantity += 1;
    }
}

class Basket extends AggregateRoot<number>
{
    private readonly label: string;
    private readonly items: BasketItem[];

    private constructor(identity: Identity<number>, label: string, items: BasketItem[])
    {
        super(identity);
        this.label = label;
        this.items = items;
    }

    public static reconstitute(id: number, label: string, items: BasketItem[]): Basket
    {
        return new Basket(Identity.of(id), label, items);
    }

    public getLabel(): string
    {
        return this.label;
    }

    public getItems(): readonly BasketItem[]
    {
        return this.items;
    }
}

type BasketParts = { readonly items: BasketItem[] };

class BasketRepository extends AggregateRepository<typeof baskets, Basket, BasketParts>
{
    protected readonly table = baskets;

    protected override readonly parts = parts(baskets, {
        items: ownsMany(basketItems, {
            via: basketItems.basketId,
            children: (basket: Basket) => basket.getItems(),
            toDomain: (row) => BasketItem.reconstitute(row.id, row.quantity),
            toRow: (item) => ({ quantity: item.getQuantity() }),
        }),
    });

    protected toDomain(row: InferRow<typeof baskets>, basketParts: BasketParts): Basket
    {
        return Basket.reconstitute(row.id, row.label, basketParts.items);
    }

    protected toRow(basket: Basket): InferInsert<typeof baskets>
    {
        return { label: basket.getLabel() };
    }
}

const boundDatabases: FakeOrmDatabase[] = [];
const loggerRestorers: (() => void)[] = [];

/**
 * A fresh fake per case, with an `archive` connection beside `primary`:
 * notes 1 to 4, user 1 and the post they wrote, an archived note, and a
 * basket holding one item.
 */
function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind({
        extraConnections: { archive: { driver: "postgres", host: "archive.internal", database: "archive_db", username: "app_user" } },
    })
        .hold("notes", [1, 2, 3, 4].map((id) => ({ id: id, body: `stored ${id}` })))
        .hold("users", [{ id: 1, name: "ann" }])
        .hold("posts", [{ id: 1, title: "one", author_id: 1 }])
        .hold("archived_notes", [{ id: 1, body: "archived" }])
        .hold("baskets", [{ id: 1, label: "weekly" }])
        .hold("basket_items", [{ id: 11, basket_id: 1, quantity: 2 }]);

    boundDatabases.push(database);

    return database;
}

function captureLogs(): CapturingTransport
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    return transport;
}

function serialisationFailure(): SerializationFailureError
{
    return new SerializationFailureError("could not serialize access", { sqlState: "40001", sql: "commit", parameterCount: 0 });
}

/** The UPDATE statements sent so far, by their bound values. */
function updatesOf(database: FakeOrmDatabase): readonly (readonly unknown[])[]
{
    return database.statements()
        .filter((statement) => statement.text.startsWith("update "))
        .map((statement) => statement.parameters);
}

/** How many SELECTs `work` sent from `tableName`: none when a finder answered from the identity map. */
async function selectsFromDuring(database: FakeOrmDatabase, tableName: string, work: () => Promise<unknown>): Promise<number>
{
    const isSelectFromTable = (statementText: string): boolean => statementText.startsWith("select ") && statementText.includes(`from "${tableName}"`);
    const selectsBefore = database.statements().filter((statement) => isSelectFromTable(statement.text)).length;

    await work();

    return database.statements().filter((statement) => isSelectFromTable(statement.text)).length - selectsBefore;
}

async function failureOf(work: Promise<unknown>): Promise<unknown>
{
    return await work.then(() => null, (failure: unknown) => failure);
}

/** The request-end warnings of tracked objects changed and never staged, by their context. */
async function changedNeverStagedWarnings(transport: CapturingTransport): Promise<readonly unknown[]>
{
    await log().flush();

    return transport.records()
        .filter((record) => record.level === LogLevel.WARN && record.message.includes("never staged"))
        .map((record) => record.context);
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

describe("a retried attempt starts from fresh objects", () => {
    test("Regression: a row the failed attempt first loaded and built on is read afresh by the next attempt, so its change is written once, when the server refused the attempt's COMMIT", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const bodiesEachAttemptRead: string[] = [];
        const objectsEachAttemptRead: object[] = [];

        await runInTestRequestScope(async () =>
        {
            database.failNextStatementContaining("commit", serialisationFailure());

            await database.engine.transactional(async () =>
            {
                const note = await repository.findOrFail(1);

                objectsEachAttemptRead.push(note);
                bodiesEachAttemptRead.push(note.body);
                note.body = `${note.body}, appended`;
                repository.stage(note);
                await database.engine.commit();
            }, { retries: 1 });
        });

        // The failed attempt appended once; were its object handed to the
        // next attempt, that one would append again, onto the first edit.
        expect(bodiesEachAttemptRead).toEqual(["stored 1", "stored 1"]);
        expect(objectsEachAttemptRead[1]).not.toBe(objectsEachAttemptRead[0]);
        expect(updatesOf(database)).toEqual([["stored 1, appended", 1], ["stored 1, appended", 1]]);
    });

    test("Regression: the same when a statement inside the attempt fails, so the attempt ends by its rollback rather than its COMMIT", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const bodiesEachAttemptRead: string[] = [];

        await runInTestRequestScope(async () =>
        {
            database.failNextStatementContaining('update "notes"', serialisationFailure());

            await database.engine.transactional(async () =>
            {
                const note = await repository.findOrFail(1);

                bodiesEachAttemptRead.push(note.body);
                note.body = `${note.body}, appended`;
                repository.stage(note);
                await database.engine.commit();
            }, { retries: 1 });
        });

        // The failed attempt's UPDATE was sent, and refused.
        expect(bodiesEachAttemptRead).toEqual(["stored 1", "stored 1"]);
        expect(updatesOf(database)).toEqual([["stored 1, appended", 1], ["stored 1, appended", 1]]);
        expect(database.statements().map((statement) => statement.text).filter((statementText) => ["begin", "rollback", "commit"].includes(statementText)))
            .toEqual(["begin", "rollback", "begin", "commit"]);
    });

    test("rows a finder and a relation first loaded are read afresh too: the next attempt's post and author are new objects, each read again from the database", async () => {
        const database = bindDatabase();
        const postRepository = new PostRepository();
        const userRepository = new UserRepository();
        const postsEachAttemptRead: object[] = [];
        const authorsEachAttemptRead: User[] = [];

        await runInTestRequestScope(async () =>
        {
            database.failNextStatementContaining("commit", serialisationFailure());

            await database.engine.transactional(async () =>
            {
                const [post] = await postRepository.with(postRepository.relations.author).findMany([1]);

                if (post === undefined)
                {
                    throw new Error("unreachable: the fake holds post 1");
                }

                postsEachAttemptRead.push(post);
                authorsEachAttemptRead.push(post.author);
                post.author.name = `${post.author.name}, renamed`;
            }, { retries: 1 });

            // The attempt that stood loaded the author, so a find answers
            // from the identity map with that attempt's object.
            expect(await selectsFromDuring(database, "users", async () =>
            {
                expect(await userRepository.findOrFail(1)).toBe(authorsEachAttemptRead[1] as User);
            })).toBe(0);
        });

        expect(postsEachAttemptRead[1]).not.toBe(postsEachAttemptRead[0]);
        expect(authorsEachAttemptRead[1]).not.toBe(authorsEachAttemptRead[0]);
        expect(database.statements().filter((statement) => statement.text.startsWith("select ") && statement.text.includes('from "users"'))).toHaveLength(2);
    });

    test("an aggregate the failed attempt first loaded is read afresh with its parts, so the next attempt's part holds the stored quantity, not the failed attempt's", async () => {
        const database = bindDatabase();
        const repository = new BasketRepository();
        const quantitiesEachAttemptRead: number[] = [];
        const itemsEachAttemptRead: object[] = [];

        await runInTestRequestScope(async () =>
        {
            database.failNextStatementContaining("commit", serialisationFailure());

            await database.engine.transactional(async () =>
            {
                const basket = await repository.findOrFail(1);
                const [item] = basket.getItems();

                if (item === undefined)
                {
                    throw new Error("unreachable: the fake's basket holds item 11");
                }

                itemsEachAttemptRead.push(item);
                quantitiesEachAttemptRead.push(item.getQuantity());
                item.addOne();
                repository.stage(basket);
                await database.engine.commit();
            }, { retries: 1 });
        });

        expect(quantitiesEachAttemptRead).toEqual([2, 2]);
        expect(itemsEachAttemptRead[1]).not.toBe(itemsEachAttemptRead[0]);
        expect(updatesOf(database)).toEqual([[3, 11], [3, 11]]);
    });

    test("a row first loaded inside a nested transactional() that released is let go when the attempt around it rolls back", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const bodiesEachAttemptRead: string[] = [];

        await runInTestRequestScope(async () =>
        {
            database.failNextStatementContaining("commit", serialisationFailure());

            await database.engine.transactional(async () =>
            {
                await database.engine.transactional(async () =>
                {
                    const note = await repository.findOrFail(1);

                    bodiesEachAttemptRead.push(note.body);
                    note.body = `${note.body}, appended`;
                    repository.stage(note);
                    await database.engine.commit();
                });
            }, { retries: 1 });
        });

        expect(bodiesEachAttemptRead).toEqual(["stored 1", "stored 1"]);
        expect(updatesOf(database)).toEqual([["stored 1, appended", 1], ["stored 1, appended", 1]]);
    });

    test("a row the failed attempt first loaded and deleted through a commit inside it is read afresh: the rollback tracks it again, then lets it go", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const objectsEachAttemptRead: object[] = [];
        const selectsEachAttemptSent: number[] = [];

        await runInTestRequestScope(async () =>
        {
            database.failNextStatementContaining("commit", serialisationFailure());

            await database.engine.transactional(async () =>
            {
                selectsEachAttemptSent.push(await selectsFromDuring(database, "notes", async () =>
                {
                    objectsEachAttemptRead.push(await repository.findOrFail(1));
                }));

                repository.remove(objectsEachAttemptRead.at(-1) as Note);
                await database.engine.commit();
            }, { retries: 1 });

            // The deleted object keeps its record, put back by the rollback.
            expect(database.engine.isTracked(objectsEachAttemptRead[0] as object)).toBe(true);
        });

        expect(selectsEachAttemptSent).toEqual([1, 1]);
        expect(objectsEachAttemptRead[1]).not.toBe(objectsEachAttemptRead[0]);
    });

    test("a retried db().transaction() lets go the same way, since the rollback is the transaction's, whichever call opened it", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const bodiesEachAttemptRead: string[] = [];

        await runInTestRequestScope(async () =>
        {
            database.failNextStatementContaining("commit", serialisationFailure());

            await db().transaction(async () =>
            {
                const note = await repository.findOrFail(1);

                bodiesEachAttemptRead.push(note.body);
                note.body = `${note.body}, appended`;
                repository.stage(note);
                await database.engine.commit();
            }, { retries: 1 });
        });

        expect(bodiesEachAttemptRead).toEqual(["stored 1", "stored 1"]);
        expect(updatesOf(database)).toEqual([["stored 1, appended", 1], ["stored 1, appended", 1]]);
    });
});

describe("two failed attempts in a row", () => {
    test("each lets go of what it first loaded, so the third attempt reads the row afresh and builds on what the database holds", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const bodiesEachAttemptRead: string[] = [];
        const objectsEachAttemptRead: object[] = [];

        await runInTestRequestScope(async () =>
        {
            database.failNextStatementContaining("commit", serialisationFailure());
            database.failNextStatementContaining("commit", serialisationFailure());

            await database.engine.transactional(async () =>
            {
                const note = await repository.findOrFail(1);

                objectsEachAttemptRead.push(note);
                bodiesEachAttemptRead.push(note.body);
                note.body = `${note.body}, appended`;
                repository.stage(note);
                await database.engine.commit();
            }, { retries: 2 });
        });

        expect(bodiesEachAttemptRead).toEqual(["stored 1", "stored 1", "stored 1"]);
        expect(new Set(objectsEachAttemptRead).size).toBe(3);
        expect(updatesOf(database)).toEqual([["stored 1, appended", 1], ["stored 1, appended", 1], ["stored 1, appended", 1]]);
    });

    test("Regression: an object kept from the first, removed through a commit inside the second, stays out of the identity map when the second rolls back, so the third reads the row afresh rather than the first attempt's edited object", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const keptNotes: Note[] = [];
        let attemptCount = 0;
        const thirdAttempt: { selects: number; readTheKeptObject: boolean; body: string | null } = { selects: -1, readTheKeptObject: true, body: null };

        await runInTestRequestScope(async () =>
        {
            database.failNextStatementContaining("commit", serialisationFailure());
            database.failNextStatementContaining("commit", serialisationFailure());

            await database.engine.transactional(async () =>
            {
                attemptCount += 1;

                if (attemptCount === 1)
                {
                    const note = await repository.findOrFail(1);

                    note.body = "edited by the first attempt";
                    keptNotes.push(note);

                    return;
                }

                if (attemptCount === 2)
                {
                    // The second attempt reads its own object, then deletes
                    // the row through the object the first attempt kept.
                    keptNotes.push(await repository.findOrFail(1));
                    repository.remove(keptNotes[0] as Note);
                    await database.engine.commit();

                    return;
                }

                thirdAttempt.selects = await selectsFromDuring(database, "notes", async () =>
                {
                    const note = await repository.findOrFail(1);

                    thirdAttempt.readTheKeptObject = note === keptNotes[0];
                    thirdAttempt.body = note.body;
                });
            }, { retries: 2 });

            // The kept object keeps its record: the rollback undid its deletion.
            expect(database.engine.isTracked(keptNotes[0] as Note)).toBe(true);
        });

        expect(attemptCount).toBe(3);
        expect(thirdAttempt).toEqual({ selects: 1, readTheKeptObject: false, body: "stored 1" });
    });
});

describe("an object held from before the attempt", () => {
    test("keeps the edits the failed attempt made, and a read inside the next attempt hands that same object back, so building on its value writes the change twice", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const objectsEachAttemptRead: object[] = [];

        await runInTestRequestScope(async () =>
        {
            const heldNote = await repository.findOrFail(1);

            database.failNextStatementContaining("commit", serialisationFailure());

            await database.engine.transactional(async () =>
            {
                const note = await repository.findOrFail(1);

                objectsEachAttemptRead.push(note);
                note.body = `${note.body}, appended`;
                repository.stage(note);
                await database.engine.commit();
            }, { retries: 1 });

            expect(objectsEachAttemptRead).toHaveLength(2);
            expect(objectsEachAttemptRead[0]).toBe(heldNote);
            expect(objectsEachAttemptRead[1]).toBe(heldNote);
        });

        expect(updatesOf(database)).toEqual([["stored 1, appended", 1], ["stored 1, appended, appended", 1]]);
    });

    test("an object the code kept from a failed attempt is out of the identity map, so the next attempt builds another, while the kept one keeps its record: staged after the transaction, it commits as an UPDATE of its edits", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const keptNotes: Note[] = [];

        await runInTestRequestScope(async () =>
        {
            database.failNextStatementContaining("commit", serialisationFailure());

            await database.engine.transactional(async () =>
            {
                const note = await repository.findOrFail(1);

                keptNotes.push(note);

                if (keptNotes.length === 1)
                {
                    note.body = "edited by the failed attempt";
                    repository.stage(note);
                    await database.engine.commit();
                }
            }, { retries: 1 });

            const [failedAttemptsNote, standingAttemptsNote] = keptNotes;

            if (failedAttemptsNote === undefined || standingAttemptsNote === undefined)
            {
                throw new Error("unreachable: each attempt kept the note it read");
            }

            expect(failedAttemptsNote).not.toBe(standingAttemptsNote);
            expect(await repository.findOrFail(1)).toBe(standingAttemptsNote);
            expect(database.engine.isTracked(failedAttemptsNote)).toBe(true);

            repository.stage(failedAttemptsNote);
            await database.engine.commit();
        });

        expect(updatesOf(database)).toEqual([["edited by the failed attempt", 1], ["edited by the failed attempt", 1]]);
        expect(database.insertedRowsSoFar()).toEqual([]);
    });
});

describe("a transaction that rolls back without a retry", () => {
    test("lets go of what it first loaded as well: a read after transactional() throws builds the row afresh, without the rolled-back work's edit", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            let noteTheWorkLoaded: Note | null = null;
            const workFailure = new Error("the work fails after its edit");
            const failure = await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                const note = await repository.findOrFail(1);

                noteTheWorkLoaded = note;
                note.body = "edited by rolled-back work";

                throw workFailure;
            }), Error);

            expect(failure).toBe(workFailure);

            let noteReadAfterwards: Note | null = null;

            expect(await selectsFromDuring(database, "notes", async () =>
            {
                noteReadAfterwards = await repository.findOrFail(1);
            })).toBe(1);
            expect(noteReadAfterwards).not.toBe(noteTheWorkLoaded);
            expect((noteReadAfterwards as Note | null)?.body).toBe("stored 1");
        });
    });

    test("the request-end report warns of a held object's edit the rolled-back work made, and not of the objects it first loaded, which left the identity map", async () => {
        const transport = captureLogs();
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInEndingTestRequestScope(async () =>
        {
            const heldNote = await repository.findOrFail(1);
            const workFailure = new Error("the work fails after both edits");

            expect(await failureOf(database.engine.transactional(async () =>
            {
                heldNote.body = "edited, and held from before";

                const firstLoadedNote = await repository.findOrFail(2);

                firstLoadedNote.body = "edited, and first loaded inside";

                throw workFailure;
            }))).toBe(workFailure);
        });

        expect(await changedNeverStagedWarnings(transport)).toEqual([{ changedObjectCount: 1, changedObjectsByTable: { notes: 1 } }]);
    });
});

describe("a transaction whose connection is lost", () => {
    test("rolls back without sending its ROLLBACK, and lets go of what it first loaded too: a read after it builds the row afresh", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            let noteTheWorkLoaded: Note | null = null;

            await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                const note = await repository.findOrFail(1);

                note.body = "edited before the connection was lost";
                noteTheWorkLoaded = note;
                database.failNextStatementContaining('from "notes"', new ConnectionLostError("the fake database", "lost mid-transaction"));
                await repository.find(2);
            }), ConnectionLostError);

            const readAfter: { note: Note | null } = { note: null };

            expect(await selectsFromDuring(database, "notes", async () =>
            {
                readAfter.note = await repository.findOrFail(1);
            })).toBe(1);
            expect(readAfter.note).not.toBe(noteTheWorkLoaded);
            expect(readAfter.note?.body).toBe("stored 1");
        });

        expect(database.statements().map((statement) => statement.text).filter((statementText) => statementText === "rollback")).toEqual([]);
    });
});

describe("a transaction that commits", () => {
    test("keeps what it first loaded: a find after the transaction answers from the identity map with the same object", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const noteTheWorkLoaded = await database.engine.transactional(async () => await repository.findOrFail(1));

            expect(await selectsFromDuring(database, "notes", async () =>
            {
                expect(await repository.findOrFail(1)).toBe(noteTheWorkLoaded);
            })).toBe(0);
        });
    });

    test("a COMMIT whose answer was lost keeps what it first loaded too, since the work may stand", async () => {
        captureLogs();
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            let noteTheWorkLoaded: Note | null = null;

            database.failNextStatementContaining("commit", new ConnectionLostError("the fake database", "lost while committing"));

            await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                noteTheWorkLoaded = await repository.findOrFail(1);
            }), ConnectionLostError);

            expect(await selectsFromDuring(database, "notes", async () =>
            {
                expect(await repository.findOrFail(1)).toBe(noteTheWorkLoaded as Note | null as Note);
            })).toBe(0);
        });
    });
});

describe("a savepoint scope's rollback", () => {
    test("lets nothing go: an object a failed nested transactional() first loaded stays held, with its edit, until the transaction around it rolls back", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const scopeFailure = new Error("the nested scope fails");
            const transactionFailure = new Error("the transaction around it fails too");
            const notesRead: Note[] = [];
            const scopeOutcomes: unknown[] = [];
            const selectsAfterTheScope: number[] = [];

            const transactionOutcome = await failureOf(database.engine.transactional(async () =>
            {
                scopeOutcomes.push(await failureOf(database.engine.transactional(async () =>
                {
                    const note = await repository.findOrFail(1);

                    notesRead.push(note);
                    note.body = "edited inside the failed scope";

                    throw scopeFailure;
                })));

                selectsAfterTheScope.push(await selectsFromDuring(database, "notes", async () =>
                {
                    notesRead.push(await repository.findOrFail(1));
                }));

                throw transactionFailure;
            }));
            const [noteTheScopeLoaded, noteReadAfterTheScope] = notesRead;

            expect(transactionOutcome).toBe(transactionFailure);
            expect(scopeOutcomes).toEqual([scopeFailure]);
            expect(selectsAfterTheScope).toEqual([0]);
            expect(noteReadAfterTheScope).toBe(noteTheScopeLoaded as Note);
            expect(noteReadAfterTheScope?.body).toBe("edited inside the failed scope");
            expect(await selectsFromDuring(database, "notes", async () =>
            {
                expect(await repository.findOrFail(1)).not.toBe(noteTheScopeLoaded as Note);
            })).toBe(1);
        });
    });
});

describe("which transaction an object belongs to", () => {
    test("a row of a table on another connection, read inside a transaction on primary, is read outside it, so the transaction's rollback leaves its object held", async () => {
        const database = bindDatabase();
        const repository = new ArchivedNoteRepository();

        await runInTestRequestScope(async () =>
        {
            let archivedNoteTheWorkLoaded: ArchivedNote | null = null;
            const workFailure = new Error("the work fails on primary");

            expect(await failureOf(database.engine.transactional(async () =>
            {
                archivedNoteTheWorkLoaded = await repository.findOrFail(1);

                throw workFailure;
            }))).toBe(workFailure);

            expect(await selectsFromDuring(database, "archived_notes", async () =>
            {
                expect(await repository.findOrFail(1)).toBe(archivedNoteTheWorkLoaded as ArchivedNote | null as ArchivedNote);
            })).toBe(0);
        });
    });

    test("a primary row read in a transaction on archive, itself inside one on primary, belongs to primary's: archive's rollback leaves it held, primary's lets it go", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const archiveFailure = new Error("the archive transaction fails");
            const primaryFailure = new Error("the primary transaction fails too");
            const notesRead: Note[] = [];
            const archiveOutcomes: unknown[] = [];
            const selectsAfterArchiveRolledBack: number[] = [];

            const primaryOutcome = await failureOf(database.engine.transactional(async () =>
            {
                archiveOutcomes.push(await failureOf(database.engine.transactional(async () =>
                {
                    notesRead.push(await repository.findOrFail(1));

                    throw archiveFailure;
                }, { connection: "archive" })));

                selectsAfterArchiveRolledBack.push(await selectsFromDuring(database, "notes", async () =>
                {
                    notesRead.push(await repository.findOrFail(1));
                }));

                throw primaryFailure;
            }));
            const [noteReadInsideArchive, noteReadAfterArchiveRolledBack] = notesRead;

            expect(primaryOutcome).toBe(primaryFailure);
            expect(archiveOutcomes).toEqual([archiveFailure]);
            expect(selectsAfterArchiveRolledBack).toEqual([0]);
            expect(noteReadAfterArchiveRolledBack).toBe(noteReadInsideArchive as Note);
            expect(await selectsFromDuring(database, "notes", async () =>
            {
                expect(await repository.findOrFail(1)).not.toBe(noteReadInsideArchive as Note);
            })).toBe(1);
        });
    });

    test("each transaction lets go only of what it first loaded: a row a committed one loaded stays held when a later one, which read it again, rolls back", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const noteTheFirstLoaded = await database.engine.transactional(async () => await repository.findOrFail(1));
            const secondFailure = new Error("the second transaction fails");
            const notesTheSecondRead: Note[] = [];

            const secondOutcome = await failureOf(database.engine.transactional(async () =>
            {
                notesTheSecondRead.push(await repository.findOrFail(1));
                notesTheSecondRead.push(await repository.findOrFail(2));

                throw secondFailure;
            }));
            const [noteTheSecondReadAgain, noteTheSecondLoaded] = notesTheSecondRead;

            expect(secondOutcome).toBe(secondFailure);
            expect(noteTheSecondReadAgain).toBe(noteTheFirstLoaded);
            expect(await selectsFromDuring(database, "notes", async () =>
            {
                expect(await repository.findOrFail(1)).toBe(noteTheFirstLoaded);
            })).toBe(0);
            expect(await selectsFromDuring(database, "notes", async () =>
            {
                expect(await repository.findOrFail(2)).not.toBe(noteTheSecondLoaded as Note);
            })).toBe(1);
        });
    });
});

describe("what the unit of work keeps to let go of what a transaction first loaded", () => {
    test("one transaction registers one undo, however many objects its work first loads", async () => {
        const database = bindDatabase();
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

                const registerTransactionRollbackListener = session.registerTransactionRollbackListener.bind(session);

                session.registerTransactionRollbackListener = (listener) =>
                {
                    registrationCount += 1;
                    registerTransactionRollbackListener(listener);
                };

                await repository.findMany([1, 2, 3]);
                await repository.findOrFail(4);
            });
        });

        expect(registrationCount).toBe(1);
    });

    test.each(["committed", "rolled back"] as const)("a read from work a transaction left running once it %s runs outside it, and tracks its row as any such read does: nothing refuses it, and nothing lets it go", async (settledOutcome) => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            let releaseStraggler: () => void = () => undefined;
            const stragglerMayRead = new Promise<void>((resolve) =>
            {
                releaseStraggler = resolve;
            });
            const stragglerReads: Promise<Note>[] = [];
            const workFailure = new Error("the transaction's work fails");

            const transactionOutcome = await failureOf(database.engine.transactional(async () =>
            {
                stragglerReads.push((async () =>
                {
                    await stragglerMayRead;

                    return await repository.findOrFail(3);
                })());

                if (settledOutcome === "rolled back")
                {
                    throw workFailure;
                }
            }));

            expect(transactionOutcome).toBe(settledOutcome === "rolled back" ? workFailure : null);

            releaseStraggler();

            const [stragglerRead] = stragglerReads;
            const noteTheStragglerRead = await stragglerRead;

            expect(noteTheStragglerRead?.body).toBe("stored 3");
            expect(await selectsFromDuring(database, "notes", async () =>
            {
                expect(await repository.findOrFail(3)).toBe(noteTheStragglerRead as Note);
            })).toBe(0);
        });
    });
});

describe("rows a transaction's work read and did not wait for, back after it began to settle", () => {
    // The read's statement ran inside the transaction, so its rows show what the
    // transaction changed, which a rollback undoes. They must not enter the
    // identity map, or the next read of the row would hand the rolled-back
    // values out and a later commit would write them back.
    function bindDatabaseWithLatency(): FakeOrmDatabase
    {
        const database = FakeOrmDatabase.bind({
            executeLatencyMs: 5,
            extraConnections: { archive: { driver: "postgres", host: "archive.internal", database: "archive_db", username: "app_user" } },
        })
            .hold("notes", [1, 2, 3, 4].map((id) => ({ id: id, body: `stored ${id}` })))
            .hold("users", [{ id: 1, name: "ann" }])
            .hold("posts", [{ id: 1, title: "one", author_id: 1 }])
            .hold("archived_notes", [{ id: 1, body: "archived" }])
            .hold("codes", [{ code: "a", label: "stored a" }, { code: "b", label: "stored b" }])
            .hold("baskets", [{ id: 1, label: "weekly" }])
            .hold("basket_items", [{ id: 11, basket_id: 1, quantity: 2 }]);

        boundDatabases.push(database);

        return database;
    }

    /** Makes the next SELECT of a note by key answer with `body`, as the server does inside the transaction that changed it. */
    function answerNextNoteReadWith(database: FakeOrmDatabase, body: string): void
    {
        database.reshapeAnswerToNextStatementContaining('"notes"."id" = $1 limit $2', (answer) => ({
            ...answer,
            rows: answer.rows.map((row) => ({ ...row, c1: body })),
        }));
    }

    function expectRefusedAsTrackedRead(failure: unknown, settledOutcome?: "committed" | "rolled back"): void
    {
        expect(failure).toBeInstanceOf(TransactionSettledError);

        const settledFailure = failure as TransactionSettledError;

        expect(settledFailure.work).toBe("tracked read");
        expect(settledFailure.message).toContain("came back, after the transaction on connection 'primary' had settled");

        if (settledOutcome !== undefined)
        {
            expect(settledFailure.settledOutcome).toBe(settledOutcome);
        }
    }

    test("Regression: a sibling read the work did not wait for, still in flight when another lookup fails the work, is refused, so the next read of its row asks the database", async () => {
        const database = bindDatabaseWithLatency();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            let siblingRefusal: Promise<unknown> = Promise.resolve(null);

            const workFailure = await failureOf(database.engine.transactional(async () =>
            {
                await db().update(notes).set({ body: "uncommitted" }).where(notes.id.eq(2)).execute();
                database.reshapeAnswerToNextStatementContaining('"notes"."id" = $1 limit $2', (answer) => answer);
                answerNextNoteReadWith(database, "uncommitted");

                const missingNote = repository.findOrFail(999);
                const sibling = repository.findOrFail(2);

                siblingRefusal = failureOf(sibling);

                await Promise.all([missingNote, sibling]);
            }));

            expect(workFailure).toBeInstanceOf(EntityNotFoundError);
            expectRefusedAsTrackedRead(await siblingRefusal, "rolled back");

            let noteAfterwards: Note | null = null;

            expect(await selectsFromDuring(database, "notes", async () =>
            {
                noteAfterwards = await repository.findOrFail(2);
            })).toBe(1);
            expect((noteAfterwards as Note | null)?.body).toBe("stored 2");
        });
    });

    test("Regression: a read a failed attempt started and did not wait for is refused, so the retry reads its row afresh and writes its own change once", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            let attempt = 0;
            let leftoverRead: Promise<unknown> = Promise.resolve(null);
            let noteTheRetryRead: Note | null = null;

            database.failNextStatementContaining("commit", serialisationFailure());

            await database.engine.transactional(async () =>
            {
                attempt += 1;

                if (attempt === 1)
                {
                    await db().update(notes).set({ body: "uncommitted" }).where(notes.id.eq(2)).execute();
                    answerNextNoteReadWith(database, "uncommitted");
                    leftoverRead = failureOf(repository.findOrFail(2));

                    return;
                }

                noteTheRetryRead = await repository.findOrFail(2);
                noteTheRetryRead.body = `${noteTheRetryRead.body}, appended`;
                repository.stage(noteTheRetryRead);
                await database.engine.commit();
            }, { retries: 1 });

            expect(attempt).toBe(2);
            expectRefusedAsTrackedRead(await leftoverRead);
            expect(updatesOf(database).at(-1)).toEqual(["stored 2, appended", 2]);
            expect(await selectsFromDuring(database, "notes", async () =>
            {
                expect(await repository.findOrFail(2)).toBe(noteTheRetryRead as Note);
            })).toBe(0);
        });
    });

    test.each(["firstOrCreate", "updateOrCreate"] as const)("%s() the work did not await is refused before SQL when its transaction settles during the manual-handle check", async (operation) => {
        const database = bindDatabaseWithLatency();
        const repository = new CodeRepository();

        await runInTestRequestScope(async () =>
        {
            let leftoverUpsert: Promise<unknown> = Promise.resolve(null);

            await failureOf(database.engine.transactional(async () =>
            {
                leftoverUpsert = failureOf(repository[operation]({ code: "b" }, { label: "upserted inside" }));

                throw new Error("the work fails");
            }));

            const refusal = await leftoverUpsert;

            expect(refusal).toBeInstanceOf(TransactionSettledError);
            expect(refusal).toMatchObject({ connectionName: "primary", settledOutcome: "rolled back", work: "handle use" });
            expect(database.writeStatements()).toEqual([]);

            let codeAfterwards: MutableRow<typeof codes> | null = null;

            expect(await selectsFromDuring(database, "codes", async () =>
            {
                codeAfterwards = await repository.findOrFail("b");
            })).toBe(1);
            expect((codeAfterwards as MutableRow<typeof codes> | null)?.label).toBe("stored b");
        });
    });

    test("Regression: an upsert's rows arriving after its transaction began to roll back are refused, so the next read asks the database", async () => {
        const database = bindDatabaseWithLatency();
        const repository = new CodeRepository();

        await runInTestRequestScope(async () =>
        {
            let leftoverUpsert: Promise<unknown> = Promise.resolve(null);
            const upsertAnswered = Promise.withResolvers<void>();

            await failureOf(database.engine.transactional(async () =>
            {
                database.reshapeAnswerToNextStatementContaining('insert into "codes"', (answer) => ({
                    ...answer,
                    rows: answer.rows.map((row) => ({ ...row, c1: "upserted inside" })),
                }));
                database.whileAnsweringNextStatementContaining('insert into "codes"', upsertAnswered.resolve);
                leftoverUpsert = failureOf(repository.updateOrCreate({ code: "b" }, { label: "upserted inside" }));

                await upsertAnswered.promise;

                throw new Error("the work fails");
            }));

            expectRefusedAsTrackedRead(await leftoverUpsert, "rolled back");

            let codeAfterwards: MutableRow<typeof codes> | null = null;

            expect(await selectsFromDuring(database, "codes", async () =>
            {
                codeAfterwards = await repository.findOrFail("b");
            })).toBe(1);
            expect((codeAfterwards as MutableRow<typeof codes> | null)?.label).toBe("stored b");
        });
    });

    test("an aggregate read the work did not wait for is refused, and tracks neither the root nor its parts", async () => {
        const database = bindDatabaseWithLatency();
        const repository = new BasketRepository();

        await runInTestRequestScope(async () =>
        {
            let leftoverRead: Promise<unknown> = Promise.resolve(null);

            await database.engine.transactional(async () =>
            {
                leftoverRead = failureOf(repository.findOrFail(1));
            });

            expectRefusedAsTrackedRead(await leftoverRead, "committed");
            expect(await selectsFromDuring(database, "baskets", async () =>
            {
                expect((await repository.findOrFail(1)).getItems()).toHaveLength(1);
            })).toBe(1);
        });
    });

    test("the rows of a relation load that come back after the transaction settled are refused, and the rows the read tracked before are let go by the rollback", async () => {
        const database = bindDatabaseWithLatency();
        const postRepository = new PostRepository();
        const userRepository = new UserRepository();
        const noteRepository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            let leftoverRead: Promise<unknown> = Promise.resolve(null);

            // The posts come back first and are tracked inside the transaction; the
            // lookup of a missing note fails the work while the author load, issued
            // after it, is still in flight.
            await failureOf(database.engine.transactional(async () =>
            {
                const read = failureOf(postRepository.with(postRepository.relations.author).findMany([1]));

                leftoverRead = read;
                await Promise.all([read, noteRepository.findOrFail(999)]);
            }));

            expectRefusedAsTrackedRead(await leftoverRead, "rolled back");
            expect(await selectsFromDuring(database, "users", async () =>
            {
                expect((await userRepository.findOrFail(1)).name).toBe("ann");
            })).toBe(1);
            expect(await selectsFromDuring(database, "posts", async () =>
            {
                await postRepository.findOrFail(1);
            })).toBe(1);
        });
    });

    test("a read left running when its transaction committed is refused too: it ran inside the transaction, and the work that started it did not wait for it", async () => {
        const database = bindDatabaseWithLatency();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            let leftoverRead: Promise<unknown> = Promise.resolve(null);

            await database.engine.transactional(async () =>
            {
                leftoverRead = failureOf(repository.findOrFail(3));
            });

            expectRefusedAsTrackedRead(await leftoverRead, "committed");
            expect(await selectsFromDuring(database, "notes", async () =>
            {
                expect((await repository.findOrFail(3)).body).toBe("stored 3");
            })).toBe(1);
        });
    });

    test("a read of a table on another connection is not refused when a transaction on the default connection settles: it ran outside that transaction", async () => {
        const database = bindDatabaseWithLatency();
        const repository = new ArchivedNoteRepository();

        await runInTestRequestScope(async () =>
        {
            let leftoverRead: Promise<ArchivedNote | null> = Promise.resolve(null);

            await database.engine.transactional(async () =>
            {
                leftoverRead = repository.findOrFail(1);
            });

            const archivedNote = await leftoverRead;

            expect(archivedNote?.body).toBe("archived");
            expect(await selectsFromDuring(database, "archived_notes", async () =>
            {
                expect(await repository.findOrFail(1)).toBe(archivedNote as ArchivedNote);
            })).toBe(0);
        });
    });
});

describe("a chunk() walk inside a transaction", () => {
    // Behind the slow gate: the probe forces collections and waits out
    // any compilation still holding the walk's rows, about two seconds.
    slowTest("leaves the rows each batch released collectable while the transaction is still open: what it keeps to let them go on a rollback holds them weakly", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        // The released rows are asked about while the transaction, which a
        // strong hold would keep them in, is still open. The last batch is
        // not asked about, since the runtime may still hold what the most
        // recent work touched.
        await runInTestRequestScope(async () =>
        {
            await database.engine.transactional(async () =>
            {
                const rowReferences: WeakRef<object>[] = [];

                for await (const batch of repository.query().chunk(1))
                {
                    rowReferences.push(new WeakRef(batch[0] as object));
                }

                expect(rowReferences).toHaveLength(4);
                expect(await GarbageCollectionProbe.stillHeld(rowReferences.slice(0, -1))).toEqual([]);
            });
        });
    }, 15_000);
});
