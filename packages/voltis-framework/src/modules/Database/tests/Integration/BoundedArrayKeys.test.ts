import { afterEach, describe, expect, test } from "bun:test";

import { DecodedArrayBounds } from "@voltis/modules/Database/Drivers/DecodedArrayBounds";
import { RelationIntegrityError } from "@voltis/modules/Database/Errors/RelationIntegrityError";
import { belongsTo } from "@voltis/modules/Database/Orm/Helpers/belongsTo";
import { hasMany } from "@voltis/modules/Database/Orm/Helpers/hasMany";
import { relations } from "@voltis/modules/Database/Orm/Helpers/relations";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { softDeletes } from "@voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import type { FakeOrmAnswer } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";

/**
 * PostgreSQL compares an array's bounds as well as its elements, so a
 * row keyed '[0:0]={owner}' and one keyed '{owner}' are two rows,
 * though both decode to ['owner'].
 *
 * Regression: the ORM keyed both rows by their elements, so a read
 * handed out one object for the two, and every statement that found
 * the row again bound the elements alone — an UPDATE or DELETE of the
 * bounded row reached the other one, and a relation load attached the
 * other row's related rows. These cases pin what each statement binds;
 * the live suite pins what the server then does with it.
 */

const records = table("bounded_records", { id: text().array().primaryKey(), body: text() });
const softRecords = table("soft_bounded_records", { id: text().array().primaryKey(), body: text(), ...softDeletes() }, { softDeletes: true });
const children = table("bounded_children", {
    id: integer().primaryKey(),
    ownerId: text().array().references((): ReferencedColumn => records.id),
    body: text(),
});

class RecordRepository extends TableRepository<typeof records>
{
    protected readonly table = records;
    public readonly relations = relations(records, { children: hasMany(children, children.ownerId) });
}

class SoftRecordRepository extends TableRepository<typeof softRecords>
{
    protected readonly table = softRecords;
}

class ChildRepository extends TableRepository<typeof children>
{
    protected readonly table = children;
    public readonly relations = relations(children, { owner: belongsTo(records, children.ownerId) });
}

const BOUNDED_TEXT = "[0:0]={owner}";
const boundDatabases: FakeOrmDatabase[] = [];

/** An array as a read decodes it from the server's '[0:0]={owner}'. */
function boundedOwnerKey(): string[]
{
    const elements = ["owner"];

    DecodedArrayBounds.record(elements, BOUNDED_TEXT);

    return elements;
}

function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind()
        .hold("bounded_records", [
            { id: boundedOwnerKey(), body: "bounded" },
            { id: ["owner"], body: "plain" },
        ])
        .hold("soft_bounded_records", [{ id: boundedOwnerKey(), body: "bounded", deleted_at: null }])
        .hold("bounded_children", [{ id: 1, owner_id: boundedOwnerKey(), body: "bounded child" }]);

    boundDatabases.push(database);

    return database;
}

/**
 * An INSERT's answer as the server gives it: the fake hands back the
 * text it was sent, where the server hands back the array the text
 * names, with its bounds.
 */
function returningTheServersArray(answer: FakeOrmAnswer): FakeOrmAnswer
{
    return {
        ...answer,
        rows: answer.rows.map((row) => Object.fromEntries(
            Object.entries(row).map(([alias, cell]) => [alias, cell === BOUNDED_TEXT ? boundedOwnerKey() : cell])
        )),
    };
}

function lastStatementContaining(database: FakeOrmDatabase, textFragment: string): { readonly text: string; readonly parameters: readonly unknown[] }
{
    const statement = database.statements().findLast((recorded) => recorded.text.includes(textFragment));

    if (statement === undefined)
    {
        throw new Error(`no statement containing '${textFragment}' was sent`);
    }

    return statement;
}

afterEach(async () => {
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("a stored array key with explicit bounds stays a key of its own", () => {
    test("a read hands out one object per row, and a finder's elements never name the bounded row", async () => {
        const database = bindDatabase();
        const repository = new RecordRepository();

        await runInTestRequestScope(async () =>
        {
            const rows = await repository.all();
            const [bounded, plain] = [rows.find((row) => row.body === "bounded"), rows.find((row) => row.body === "plain")];

            expect(rows).toHaveLength(2);
            expect(bounded).not.toBe(plain);

            const statementCount = database.statements().length;
            const found = await repository.find(["owner"]);

            // Held under the elements' identity, the plain row is found
            // without a query; the bounded row is held under its text.
            expect(found).toBe(plain as DatabaseRow as typeof found);
            expect(database.statements()).toHaveLength(statementCount);
        });
    });

    test("an UPDATE of the bounded row finds it by the server's text, not by its elements", async () => {
        const database = bindDatabase();
        const repository = new RecordRepository();

        await runInTestRequestScope(async () =>
        {
            const bounded = await repository.query().where(records.body.eq("bounded")).firstOrFail();

            bounded.body = "bounded edit";
            repository.stage(bounded);
            await database.engine.commit();
        });

        expect(lastStatementContaining(database, 'update "bounded_records"').parameters).toEqual(["bounded edit", BOUNDED_TEXT]);
    });

    test("a DELETE and a soft removal of a bounded row bind the server's text", async () => {
        const database = bindDatabase();
        const repository = new RecordRepository();
        const softRepository = new SoftRecordRepository();

        await runInTestRequestScope(async () =>
        {
            repository.remove(await repository.query().where(records.body.eq("bounded")).firstOrFail());
            softRepository.remove(await softRepository.query().firstOrFail());
            await database.engine.commit();
        });

        expect(lastStatementContaining(database, 'delete from "bounded_records"').parameters).toEqual([BOUNDED_TEXT]);
        expect(lastStatementContaining(database, 'update "soft_bounded_records"').parameters).toContain(BOUNDED_TEXT);
    });

    test("a relation load from a read binds each owner's stored key, the bounded one as its text", async () => {
        const database = bindDatabase();
        const repository = new RecordRepository();

        await runInTestRequestScope(async () =>
        {
            const owners = await repository.query().with(repository.relations.children).get();

            // The binds include the plain owner's own key array, which
            // its request alone may read.
            expect(lastStatementContaining(database, 'from "bounded_children"').parameters).toEqual([BOUNDED_TEXT, ["owner"]]);
            expect(owners.find((owner) => owner.body === "bounded")?.children.map((child) => child.body)).toEqual(["bounded child"]);
            expect(owners.find((owner) => owner.body === "plain")?.children).toEqual([]);
        });
    });

    test("a belongsTo load from a held child binds its foreign key as stored, before and after a commit writes the child", async () => {
        const database = bindDatabase();
        const childRepository = new ChildRepository();

        await runInTestRequestScope(async () =>
        {
            const child = await childRepository.findOrFail(1);

            await childRepository.load([child], childRepository.relations.owner);
            expect(lastStatementContaining(database, 'from "bounded_records"').parameters).toEqual([BOUNDED_TEXT]);
            expect(Reflect.get(child, "owner").body).toBe("bounded");

            // The UPDATE leaves the foreign key unwritten, so the row
            // still stores it with its bounds.
            child.body = "bounded child edit";
            childRepository.stage(child);
            await database.engine.commit();
            await childRepository.load([child], childRepository.relations.owner);
            expect(lastStatementContaining(database, 'from "bounded_records"').parameters).toEqual([BOUNDED_TEXT]);
            expect(Reflect.get(child, "owner").body).toBe("bounded");
        });
    });

    test("a held child whose foreign key was edited is loaded by the edit, with no stored text sent", async () => {
        const database = bindDatabase();
        const childRepository = new ChildRepository();

        await runInTestRequestScope(async () =>
        {
            const child = await childRepository.findOrFail(1);

            child.ownerId = ["other"];

            // No row holds the edited key, so the load fails, after it
            // has asked for the edit.
            await FailureCapture.rejection(async () => await childRepository.load([child], childRepository.relations.owner), RelationIntegrityError);
            expect(lastStatementContaining(database, 'from "bounded_records"').parameters).toEqual([["other"]]);
        });
    });

    test("an INSERT given the server's text is tracked under the bounded key the row returns, and found again by it", async () => {
        const database = bindDatabase();
        const childRepository = new ChildRepository();

        database.reshapeAnswerToNextStatementContaining('insert into "bounded_children"', returningTheServersArray);

        await runInTestRequestScope(async () =>
        {
            const child = childRepository.make({ id: 2, ownerId: BOUNDED_TEXT as never, body: "made child" });

            childRepository.stage(child);
            await database.engine.commit();
            await childRepository.load([childRepository.persisted(child)], childRepository.relations.owner);

            expect(lastStatementContaining(database, 'from "bounded_records"').parameters).toEqual([BOUNDED_TEXT]);
        });
    });

    test("an INSERT of a bounded key matches the row it returns, so the commit neither refuses it nor tracks it twice", async () => {
        const database = bindDatabase();
        const repository = new RecordRepository();

        database.reshapeAnswerToNextStatementContaining('insert into "bounded_records"', returningTheServersArray);

        await runInTestRequestScope(async () =>
        {
            const made = repository.make({ id: BOUNDED_TEXT as never, body: "made" });

            repository.stage(made);
            await database.engine.commit();

            const stored = repository.persisted(made);

            stored.body = "made edit";
            repository.stage(stored);
            await database.engine.commit();
        });

        expect(lastStatementContaining(database, 'update "bounded_records"').parameters).toEqual(["made edit", BOUNDED_TEXT]);
    });

    test("an upsert onto a held bounded row keeps its foreign key's text for a later load", async () => {
        const database = bindDatabase();
        const childRepository = new ChildRepository();

        await runInTestRequestScope(async () =>
        {
            const child = await childRepository.findOrFail(1);

            // The row exists, so the values for an INSERT go unused.
            expect(await childRepository.firstOrCreate({ id: 1 }, { ownerId: ["unused"], body: "unused" })).toBe(child);
            await childRepository.load([child], childRepository.relations.owner);
            expect(lastStatementContaining(database, 'from "bounded_records"').parameters).toEqual([BOUNDED_TEXT]);
        });
    });
});
