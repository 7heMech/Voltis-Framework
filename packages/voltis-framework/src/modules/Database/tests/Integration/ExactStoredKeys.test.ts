import { afterEach, describe, expect, test } from "bun:test";

import { DecodedServerText } from "#voltis/modules/Database/Drivers/DecodedServerText";
import { RelationIntegrityError } from "#voltis/modules/Database/Errors/RelationIntegrityError";
import { belongsTo } from "#voltis/modules/Database/Orm/Helpers/belongsTo";
import { hasMany } from "#voltis/modules/Database/Orm/Helpers/hasMany";
import { relations } from "#voltis/modules/Database/Orm/Helpers/relations";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { jsonb } from "#voltis/modules/Database/Schema/Helpers/jsonb";
import { softDeletes } from "#voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import type { FakeOrmAnswer } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";

/**
 * Keys the driver cannot decode whole. PostgreSQL compares an array's
 * bounds as well as its elements, so a row keyed '[0:0]={owner}' and
 * one keyed '{owner}' are two rows, though both decode to ['owner'];
 * and the driver strips an own `__proto__` key from every document it
 * reads, so a row keyed by a document holding one decodes to the same
 * key as a row keyed by the rest of it.
 *
 * Regression: the ORM keyed such rows by what they decoded to, so a
 * read handed out one object for two rows, and every statement that
 * found a row again bound the decoded value — an UPDATE or DELETE of
 * one row reached the other, and a relation load attached the other
 * row's related rows. These cases pin what each statement binds; the
 * live suites pin what the server then does with it.
 */

const records = table("bounded_records", { id: text().array().primaryKey(), body: text() });
const softRecords = table("soft_bounded_records", { id: text().array().primaryKey(), body: text(), ...softDeletes() }, { softDeletes: true });
const children = table("bounded_children", {
    id: integer().primaryKey(),
    ownerId: text().array().references((): ReferencedColumn => records.id),
    body: text(),
});

type KeyDocument = { readonly [key: string]: string | { readonly [key: string]: string } };

const documents = table("key_documents", { id: jsonb<KeyDocument>().primaryKey(), body: text() });
const documentChildren = table("key_document_children", {
    id: integer().primaryKey(),
    ownerId: jsonb<KeyDocument>().references((): ReferencedColumn => documents.id),
    body: text(),
});

class DocumentRepository extends TableRepository<typeof documents>
{
    protected readonly table = documents;
    public readonly relations = relations(documents, { children: hasMany(documentChildren, documentChildren.ownerId) });
}

const numberKeys = table("number_keys", { id: jsonb<{ readonly n: number }>().primaryKey(), body: text() });

class NumberKeyRepository extends TableRepository<typeof numberKeys>
{
    protected readonly table = numberKeys;
}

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

    DecodedServerText.record(elements, BOUNDED_TEXT);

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

describe("a stored JSON key the decoder stripped a key from stays a key of its own", () => {
    const POLLUTED_TEXT = '{"scope": "safe", "__proto__": {"role": "admin"}}';

    /** A document as a read decodes it from the server's POLLUTED_TEXT. */
    function strippedDocument(): KeyDocument
    {
        const decodedDocument = { scope: "safe" };

        DecodedServerText.record(decodedDocument, POLLUTED_TEXT);

        return decodedDocument;
    }

    function bindDocumentDatabase(): FakeOrmDatabase
    {
        const database = FakeOrmDatabase.bind()
            .hold("key_documents", [{ id: strippedDocument(), body: "polluted" }, { id: { scope: "safe" }, body: "plain" }]);

        boundDatabases.push(database);

        return database;
    }

    /** Whether a bound document is the stored one, its `__proto__` key included. */
    function bindsStoredDocument(parameter: unknown): boolean
    {
        const boundDocuments = (Array.isArray(parameter) ? parameter : [parameter]).map((bound) => JSON.parse(String(bound)) as object);

        return boundDocuments.some((boundDocument) => Object.hasOwn(boundDocument, "__proto__"));
    }

    test("a read hands out one object per row, each without the stripped key", async () => {
        bindDocumentDatabase();
        const repository = new DocumentRepository();

        await runInTestRequestScope(async () =>
        {
            const rows = await repository.all();

            expect(rows).toHaveLength(2);
            expect(rows[0]).not.toBe(rows[1]);

            for (const row of rows)
            {
                const heldKey: unknown = row.id;

                expect(Object.hasOwn(heldKey as object, "__proto__")).toBe(false);
            }
        });
    });

    test("an UPDATE and a DELETE of the stripped row bind the document as stored", async () => {
        const database = bindDocumentDatabase();
        const repository = new DocumentRepository();

        await runInTestRequestScope(async () =>
        {
            const polluted = await repository.query().where(documents.body.eq("polluted")).firstOrFail();

            polluted.body = "polluted edit";
            repository.stage(polluted);
            await database.engine.commit();
            expect(bindsStoredDocument(lastStatementContaining(database, 'update "key_documents"').parameters.at(-1))).toBe(true);

            repository.remove(polluted);
            await database.engine.commit();
            expect(bindsStoredDocument(lastStatementContaining(database, 'delete from "key_documents"').parameters[0])).toBe(true);
        });
    });

    test("a relation load binds the stored document, from a read and from a held owner", async () => {
        const database = bindDocumentDatabase();
        const repository = new DocumentRepository();

        await runInTestRequestScope(async () =>
        {
            const owners = await repository.query().with(repository.relations.children).get();

            expect(bindsStoredDocument(lastStatementContaining(database, 'from "key_document_children"').parameters[0])).toBe(true);

            const plainOwner = owners.find((owner) => owner.body === "plain");

            await repository.load(owners.filter((owner) => owner !== plainOwner), repository.relations.children);
            expect(bindsStoredDocument(lastStatementContaining(database, 'from "key_document_children"').parameters[0])).toBe(true);
        });
    });
});

describe("a stored JSON key holding a number a JavaScript number cannot hold stays a key of its own", () => {
    const PRECISE_TEXT = '{"n": 12345678901234567890}';

    function bindNumberDatabase(): FakeOrmDatabase
    {
        // As a read decodes PRECISE_TEXT: the rounded number, with the
        // server's text kept beside the document.
        const preciseDocument = { n: 12345678901234567000 };

        DecodedServerText.record(preciseDocument, PRECISE_TEXT);

        const database = FakeOrmDatabase.bind()
            .hold("number_keys", [{ id: preciseDocument, body: "precise" }, { id: { n: 12345678901234567000 }, body: "rounded" }]);

        boundDatabases.push(database);

        return database;
    }

    test("an UPDATE of the precise row, loaded alone, binds its number as stored", async () => {
        const database = bindNumberDatabase();
        const repository = new NumberKeyRepository();

        await runInTestRequestScope(async () =>
        {
            const rows = await repository.all();

            expect(new Set(rows).size).toBe(2);

            for (const row of rows.filter((loadedRow) => loadedRow.body === "precise"))
            {
                row.body = "precise edit";
                repository.stage(row);
            }

            await database.engine.commit();
        });

        expect(lastStatementContaining(database, 'update "number_keys"').parameters.at(-1)).toBe('{"n":12345678901234567890}');
    });
});

