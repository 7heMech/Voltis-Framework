import { afterEach, describe, expect, test } from "bun:test";

import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { belongsTo } from "#voltis/modules/Database/Orm/Helpers/belongsTo";
import { relations } from "#voltis/modules/Database/Orm/Helpers/relations";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { jsonb } from "#voltis/modules/Database/Schema/Helpers/jsonb";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { FakeOrmStatement } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";

/**
 * Values reach SQL only as bound parameters. A string holding SQL's own
 * syntax — quotes, a statement separator, a comment, a placeholder, a
 * backslash, a quoted identifier, a dollar quote — handed to a
 * repository as a key, a cell, a document's key or value, an array's
 * element, a filter's parameter, a relation's narrowing, or an upsert's
 * match or values, never appears in a statement's text, escaped or
 * not, and reaches a parameter as written. Postgres's side of it — such
 * a string stored and read back as written — is pinned against the
 * server; a lone surrogate, which has no UTF-8 form, is refused here
 * before any SQL, in a text cell or anywhere in a document.
 */

const notes = table("notes", {
    slug: text().primaryKey(),
    title: text(),
    document: jsonb<Record<string, string>>(),
    labels: text().array(),
    version: integer().default(1),
}, { versionColumn: true });
const authors = table("authors", { slug: text().primaryKey(), name: text() });
const books = table("books", { id: idPrimaryKey(), title: text(), authorSlug: text().references((): ReferencedColumn => authors.slug) });

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

class BookRepository extends TableRepository<typeof books>
{
    protected readonly table = books;

    public readonly relations = relations(books, {
        author: belongsTo(authors, books.authorSlug),
    });
}

/**
 * One string holding each piece of SQL's syntax a value could be
 * mistaken for. `drop table` survives any escaping a string could be
 * spliced in with, so its absence from a statement's text shows the
 * value was never spliced in at all.
 */
const SQL_SYNTAX = "a'; drop table notes; -- $1 \\' \"notes\".\"slug\" $tag$ quoted $tag$ /* comment */ or '1'='1";
const SPLICE_MARKER = "drop table";

const boundDatabases: FakeOrmDatabase[] = [];

function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind()
        .hold("notes", [{ slug: SQL_SYNTAX, title: "stored", document: {}, labels: [], version: 1 }])
        .hold("authors", [{ slug: SQL_SYNTAX, name: SQL_SYNTAX }])
        .hold("books", [{ id: 1, title: "stored", author_slug: SQL_SYNTAX }]);

    boundDatabases.push(database);

    return database;
}

/**
 * Whether a parameter holds the string as written: within itself, as an
 * array's element, or as a key or value of the JSON document it is.
 */
function parameterHolds(parameter: unknown, expected: string): boolean
{
    if (Array.isArray(parameter))
    {
        return parameter.some((element) => parameterHolds(element, expected));
    }

    return typeof parameter === "string" && (parameter.includes(expected) || documentHolds(parameter, expected));
}

/**
 * Whether JSON text holds the string as one of its keys or values: JSON
 * escapes the string's quotes and backslashes.
 */
function documentHolds(jsonText: string, expected: string): boolean
{
    let document: unknown;

    try
    {
        document = JSON.parse(jsonText);
    }
    catch (parseFailure)
    {
        if (parseFailure instanceof SyntaxError)
        {
            return false;
        }

        throw parseFailure;
    }

    return typeof document === "object" && document !== null
        && Object.entries(document).some(([documentKey, documentValue]) => documentKey === expected || documentValue === expected);
}

/** The statements `work` sent. */
async function statementsSentBy(database: FakeOrmDatabase, work: () => Promise<unknown>): Promise<readonly FakeOrmStatement[]>
{
    const statementsBefore = database.statements().length;

    await runInTestRequestScope(work);

    return database.statements().slice(statementsBefore);
}

/** Every statement's text is free of the string, and at least one statement binds it as written. */
function expectBoundOnly(statements: readonly FakeOrmStatement[]): void
{
    expect(statements.length).toBeGreaterThan(0);
    expect(statements.filter((statement) => statement.text.includes(SPLICE_MARKER) || statement.text.includes(SQL_SYNTAX))).toEqual([]);
    expect(statements.some((statement) => statement.parameters.some((parameter) => parameterHolds(parameter, SQL_SYNTAX)))).toBe(true);
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("a string holding SQL's own syntax reaches a statement only as a bound parameter", () => {
    test("as a key: find(), findMany() and a findOrFail() that finds nothing", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        expectBoundOnly(await statementsSentBy(database, async () => await repository.find(SQL_SYNTAX)));
        expectBoundOnly(await statementsSentBy(database, async () => await repository.findMany([SQL_SYNTAX, `${SQL_SYNTAX} again`])));
        expectBoundOnly(await statementsSentBy(database, async () => await FailureCapture.rejection(async () => await repository.findOrFail(`${SQL_SYNTAX} missing`))));
    });

    test("as a new row's key, cells, document key and value, and array element, in its INSERT", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        const statements = await statementsSentBy(database, async () =>
        {
            repository.stage(repository.make({ slug: `${SQL_SYNTAX} new`, title: SQL_SYNTAX, document: { [SQL_SYNTAX]: SQL_SYNTAX }, labels: [SQL_SYNTAX] }));
            await database.engine.commit();
        });

        expectBoundOnly(statements);
        expect(statements.map((statement) => statement.text.split(" (")[0])).toEqual(['insert into "notes"']);
    });

    test("as a loaded row's changed cells, in its UPDATE, keyed by the string", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        const statements = await statementsSentBy(database, async () =>
        {
            const note = await repository.findOrFail(SQL_SYNTAX);

            note.title = SQL_SYNTAX;
            note.document = { [SQL_SYNTAX]: SQL_SYNTAX };
            note.labels = [SQL_SYNTAX];
            repository.stage(note);
            await database.engine.commit();
        });

        expectBoundOnly(statements);
        expect(statements.filter((statement) => statement.text.startsWith("update "))).toHaveLength(1);
    });

    test("as a removed row's key, in its DELETE", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        const statements = await statementsSentBy(database, async () =>
        {
            repository.hardDelete(await repository.findOrFail(SQL_SYNTAX));
            await database.engine.commit();
        });

        expectBoundOnly(statements.filter((statement) => statement.text.startsWith("delete ")));
    });

    test("as a filter's parameter, compared and listed", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        expectBoundOnly(await statementsSentBy(database, async () => await repository.query().where(notes.title.eq(SQL_SYNTAX)).get()));
        expectBoundOnly(await statementsSentBy(database, async () => await repository.query().where(notes.title.in([SQL_SYNTAX, "other"])).get()));
    });

    test("as a relation's narrowing, loaded and filtered by, and as the keys a relation load binds", async () => {
        const database = bindDatabase();
        const repository = new BookRepository();
        const narrowedAuthor = repository.relations.author.where(authors.name.eq(SQL_SYNTAX));

        expectBoundOnly(await statementsSentBy(database, async () => await repository.with(narrowedAuthor).findOrFail(1)));
        expectBoundOnly(await statementsSentBy(database, async () => await repository.query().where(narrowedAuthor.exists()).get()));
        expectBoundOnly(await statementsSentBy(database, async () => await repository.with(repository.relations.author).findOrFail(1)));
    });

    test("as an upsert's match and values, through firstOrCreate() and updateOrCreate()", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        expectBoundOnly(await statementsSentBy(database, async () =>
            await repository.firstOrCreate({ slug: `${SQL_SYNTAX} upserted` }, { title: SQL_SYNTAX, document: { [SQL_SYNTAX]: SQL_SYNTAX }, labels: [SQL_SYNTAX] })
        ));
        expectBoundOnly(await statementsSentBy(database, async () =>
            await repository.updateOrCreate({ slug: SQL_SYNTAX }, { title: SQL_SYNTAX, document: {}, labels: [] })
        ));
    });

    test("as a version, refused before any SQL by expectVersion(), which takes an integer's digits alone", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(SQL_SYNTAX);
            const statementsBefore = database.statements().length;
            const refusal = FailureCapture.thrown(() => repository.expectVersion(note, SQL_SYNTAX), QueryBuildError);

            expect(refusal.message).toContain("expectVersion() takes the version the caller saw as an integer");
            expect(refusal.message.includes(SQL_SYNTAX)).toBe(false);
            expect(database.statements().length).toBe(statementsBefore);
        });
    });
});

describe("a string with no UTF-8 form", () => {
    test("a lone surrogate in a new row's cell is refused when its commit builds the INSERT, before any SQL", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        const statements = await statementsSentBy(database, async () =>
        {
            repository.stage(repository.make({ slug: "surrogate", title: "half a pair \uD800 here", document: {}, labels: [] }));

            const refusal = await FailureCapture.rejection(async () => await database.engine.commit(), QueryBuildError);

            expect(refusal.message).toContain("a string holding a lone surrogate is not a database value");
            database.engine.discard();
        });

        expect(statements).toEqual([]);
    });

    test.each([
        ["a value", { note: "half a pair \uD800 here" }],
        ["a key", { ["\uDC00 key"]: "fine" }],
        ["a value nested in an array", { notes: [{ note: "cut \uD83D" }] }],
    ])("a lone surrogate inside a new row's document, as %s, is refused when its commit builds the INSERT, before any SQL", async (_case, document) => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        const statements = await statementsSentBy(database, async () =>
        {
            repository.stage(repository.make({ slug: "surrogate", title: "fine", document: document as Record<string, string>, labels: [] }));

            const refusal = await FailureCapture.rejection(async () => await database.engine.commit(), QueryBuildError);

            expect(refusal.message).toContain("a JSON document holding a string with a lone surrogate");
            database.engine.discard();
        });

        expect(statements).toEqual([]);
    });
});
