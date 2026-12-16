import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { UniqueViolationError } from "#voltis/modules/Database/Errors/UniqueViolationError";
import { belongsTo } from "#voltis/modules/Database/Orm/Helpers/belongsTo";
import { relations } from "#voltis/modules/Database/Orm/Helpers/relations";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { jsonb } from "#voltis/modules/Database/Schema/Helpers/jsonb";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { uuid } from "#voltis/modules/Database/Schema/Helpers/uuid";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { RedactionSentinels } from "#voltis/modules/Testing/Internal/Assertions/RedactionSentinels";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { LiveUnitOfWork } from "#voltis/modules/Testing/Internal/Database/LiveUnitOfWork";
import { ensureTestLoggerBootstrapped, installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * The ORM's hardening against a real PostgreSQL server: a string
 * holding SQL's own syntax, bound as a key, cells, a document's key and
 * value, an array's element, a filter's parameter, a relation's
 * narrowing and an upsert's match and values, is stored and read back
 * as written, and every table it names still stands; a NUL, which no
 * text column holds, is refused before any statement is sent, with
 * nothing stored; and
 * the module's two documented redaction exceptions hold as the server
 * makes them — a failed statement's error embeds the server's primary
 * message, which for the 22xxx family quotes the bound value and is the
 * one place a value reaches what Voltis writes, and a unique
 * violation's raw driver error, kept as its cause, carries the DETAIL
 * that echoes the row, which nothing Voltis writes repeats.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "orm_hardening" });

const notes = table("voltis_live_hardening_notes", {
    slug: text().primaryKey(),
    title: text(),
    document: jsonb<Record<string, string>>(),
    labels: text().array(),
    version: integer().default(1),
}, { versionColumn: true });
const authors = table("voltis_live_hardening_authors", { slug: text().primaryKey(), name: text() });
const books = table("voltis_live_hardening_books", {
    id: idPrimaryKey(),
    title: text(),
    authorSlug: text().references((): ReferencedColumn => authors.slug),
});
const references = table("voltis_live_hardening_references", { id: idPrimaryKey(), reference: uuid(), title: text() });

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

class AuthorRepository extends TableRepository<typeof authors>
{
    protected readonly table = authors;
}

class BookRepository extends TableRepository<typeof books>
{
    protected readonly table = books;

    public readonly relations = relations(books, {
        author: belongsTo(authors, books.authorSlug),
    });
}

class ReferenceRepository extends TableRepository<typeof references>
{
    protected readonly table = references;
}

/** One string holding each piece of SQL's syntax a value could be mistaken for. */
const SQL_SYNTAX = "a'; drop table voltis_live_hardening_notes; -- $1 \\' \"slug\" $tag$ quoted $tag$ /* comment */ or '1'='1";

const TABLE_NAMES = [
    "voltis_live_hardening_books",
    "voltis_live_hardening_authors",
    "voltis_live_hardening_notes",
    "voltis_live_hardening_references",
] as const;

const boundUnitsOfWork: LiveUnitOfWork[] = [];
const loggerRestorers: (() => void)[] = [];

/** A unit of work under the case's own application name, released after the case. */
function bindUnitOfWork(applicationName: string): LiveUnitOfWork
{
    const unitOfWork = LiveUnitOfWork.bind(harness, { applicationName: applicationName, withEncryption: false });

    boundUnitsOfWork.push(unitOfWork);

    return unitOfWork;
}

/** Captures every record logged at any level for the rest of the case. */
function captureLogs(): CapturingTransport
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);
    log().setLevel(LogLevel.DEBUG);
    log().setFrameworkLevel(LogLevel.DEBUG);

    return transport;
}

/** Whether each of the file's tables still stands. */
async function tablesStanding(): Promise<readonly boolean[]>
{
    const result = await harness.adminExecute(
        "select to_regclass(name) is not null as standing from unnest($1::text[]) with ordinality as listed(name, position) order by position",
        [TABLE_NAMES.map((tableName) => `${harness.schemaName}.${tableName}`)]
    );

    return result.rows.map((row) => row["standing"] === true);
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    ensureTestLoggerBootstrapped();
    await harness.start();
    await harness.adminExecuteRaw(`
        create table voltis_live_hardening_notes (
            slug text primary key,
            title text not null,
            document jsonb not null,
            labels text[] not null,
            version integer not null default 1
        );
        create table voltis_live_hardening_authors (slug text primary key, name text not null);
        create table voltis_live_hardening_books (
            id bigint generated always as identity primary key,
            title text not null,
            author_slug text not null references voltis_live_hardening_authors (slug)
        );
        create table voltis_live_hardening_references (
            id bigint generated always as identity primary key,
            reference uuid not null,
            title text not null unique
        );
    `);
});

beforeEach(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.adminExecuteRaw(`truncate ${TABLE_NAMES.join(", ")} restart identity`);
});

afterEach(async () => {
    for (const unitOfWork of boundUnitsOfWork.splice(0))
    {
        await unitOfWork.release();
    }

    for (const restoreLogger of loggerRestorers.splice(0))
    {
        restoreLogger();
    }
});

afterAll(async () => {
    await harness.stop();
});

describe("a string holding SQL's own syntax, against voltis_test", () => {
    liveTest("is stored as written through a new row's key, cells, document and array, and read back as written by a find, a filter and an upsert", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-hardening-rows");
        const repository = new NoteRepository();

        await unitOfWork.inRequest(async () =>
        {
            repository.stage(repository.make({ slug: SQL_SYNTAX, title: SQL_SYNTAX, document: { [SQL_SYNTAX]: SQL_SYNTAX }, labels: [SQL_SYNTAX] }));
            await unitOfWork.engine.commit();
        });

        const stored = await harness.adminExecute("select slug, title, document, labels from voltis_live_hardening_notes");

        expect(stored.rows).toEqual([{ slug: SQL_SYNTAX, title: SQL_SYNTAX, document: { [SQL_SYNTAX]: SQL_SYNTAX }, labels: [SQL_SYNTAX] }]);

        const readBack = await unitOfWork.inRequest(async () =>
        {
            const found = await repository.findOrFail(SQL_SYNTAX);
            const filtered = await repository.query().where(notes.title.eq(SQL_SYNTAX)).get();
            const upserted = await repository.firstOrCreate({ slug: SQL_SYNTAX }, { title: "never written", document: {}, labels: [] });

            return {
                // Copied out: the document and the array are the request's own.
                found: [found.slug, found.title, { ...found.document }, [...found.labels]],
                filteredIsFound: filtered.length === 1 && filtered[0] === found,
                upsertedIsFound: upserted === found,
            };
        });

        expect(readBack).toEqual({
            found: [SQL_SYNTAX, SQL_SYNTAX, { [SQL_SYNTAX]: SQL_SYNTAX }, [SQL_SYNTAX]],
            filteredIsFound: true,
            upsertedIsFound: true,
        });
        expect(await tablesStanding()).toEqual([true, true, true, true]);
    });

    liveTest("is matched as written by an upsert's match and stored as written from its values, and an edit writes it back as written", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-hardening-upserts");
        const repository = new NoteRepository();

        await unitOfWork.inRequest(async () =>
        {
            await repository.updateOrCreate({ slug: SQL_SYNTAX }, { title: SQL_SYNTAX, document: { [SQL_SYNTAX]: "first" }, labels: [SQL_SYNTAX] });
            await repository.updateOrCreate({ slug: SQL_SYNTAX }, { title: `${SQL_SYNTAX} again`, document: { [SQL_SYNTAX]: "second" }, labels: [SQL_SYNTAX, SQL_SYNTAX] });

            const note = await repository.findOrFail(SQL_SYNTAX);

            note.document = { [SQL_SYNTAX]: "edited" };
            repository.stage(note);
            await unitOfWork.engine.commit();
        });

        const stored = await harness.adminExecute("select slug, title, document, labels from voltis_live_hardening_notes");

        expect(stored.rows).toEqual([{ slug: SQL_SYNTAX, title: `${SQL_SYNTAX} again`, document: { [SQL_SYNTAX]: "edited" }, labels: [SQL_SYNTAX, SQL_SYNTAX] }]);
        expect(await tablesStanding()).toEqual([true, true, true, true]);
    });

    liveTest("as a relation's key and narrowing, loads and filters as written", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-hardening-relations");
        const authorRepository = new AuthorRepository();
        const bookRepository = new BookRepository();

        await unitOfWork.inRequest(async () =>
        {
            authorRepository.stage(authorRepository.make({ slug: SQL_SYNTAX, name: SQL_SYNTAX }));
            await unitOfWork.engine.commit();
            bookRepository.stage(bookRepository.make({ title: "by the author", authorSlug: SQL_SYNTAX }));
            await unitOfWork.engine.commit();
        });

        const loaded = await unitOfWork.inRequest(async () =>
        {
            const narrowedAuthor = bookRepository.relations.author.where(authors.name.eq(SQL_SYNTAX));
            const book = await bookRepository.with(narrowedAuthor).findOrFail(1);
            const filtered = await bookRepository.query().where(narrowedAuthor.exists()).get();

            return { authorName: book.author?.name ?? null, filteredTitles: filtered.map((filteredBook) => filteredBook.title) };
        });

        expect(loaded).toEqual({ authorName: SQL_SYNTAX, filteredTitles: ["by the author"] });
        expect(await tablesStanding()).toEqual([true, true, true, true]);
    });
});

describe("a NUL, which no text column holds, against voltis_test", () => {
    liveTest("in a new row's cell is refused before any statement is sent, and nothing is stored", async () => {
        const unitOfWork = bindUnitOfWork("voltis-live-hardening-nul");
        const repository = new NoteRepository();

        const refusal = await unitOfWork.inRequest(async () =>
        {
            repository.stage(repository.make({ slug: "nul", title: "a\x00b", document: {}, labels: [] }));

            return await FailureCapture.rejection(async () => await unitOfWork.engine.commit(), QueryBuildError);
        });

        expect(refusal.message).toContain("a string holding a NUL character");
        expect((await harness.adminExecute("select count(*)::int as stored from voltis_live_hardening_notes")).rows).toEqual([{ stored: 0 }]);
    });
});

describe("the module's two documented redaction exceptions, as the server makes them", () => {
    liveTest("a value the server cannot read is quoted in its primary message, which the error embeds: the one place it reaches what Voltis writes", async () => {
        const sentinels = new RedactionSentinels();
        const unreadableReference = sentinels.plant("reference");
        const transport = captureLogs();
        const unitOfWork = bindUnitOfWork("voltis-live-hardening-primary-message");
        const repository = new ReferenceRepository();

        const failure = await unitOfWork.inRequest(async () =>
        {
            // Deliberately adversarial: no uuid is spelled this way, and only the server judges a written cell.
            repository.stage(repository.make({ reference: unreadableReference, title: "unreadable" }));

            return await FailureCapture.rejection(async () => await unitOfWork.engine.commit(), QueryExecutionError);
        });

        await log().flush();

        const serverMessage = (failure.cause as Error).message;

        expect(failure.sqlState).toBe("22P02");
        expect(serverMessage).toContain(unreadableReference);
        expect(failure.message).toContain(serverMessage);
        expect(() => sentinels.assertAbsentFromError(failure)).toThrow("the value planted as 'reference' at error.message");
        sentinels.assertAbsentFromError(failure, { serverMessage: serverMessage });
        sentinels.assertAbsentFromLogRecords(transport.records(), { serverMessage: serverMessage });
    });

    liveTest("a unique violation's raw driver error keeps the DETAIL that echoes the row, and nothing Voltis writes repeats it", async () => {
        const sentinels = new RedactionSentinels();
        const duplicatedTitle = sentinels.plant("title");
        const transport = captureLogs();
        const unitOfWork = bindUnitOfWork("voltis-live-hardening-detail");
        const repository = new ReferenceRepository();

        await harness.adminExecute(
            "insert into voltis_live_hardening_references (reference, title) values ('a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', $1)",
            [duplicatedTitle]
        );

        const violation = await unitOfWork.inRequest(async () =>
        {
            repository.stage(repository.make({ reference: "b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a12", title: duplicatedTitle }));

            return await FailureCapture.rejection(async () => await unitOfWork.engine.commit(), UniqueViolationError);
        });

        await log().flush();

        expect(violation.constraintName).toBe("voltis_live_hardening_references_title_key");
        expect((violation.cause as { readonly detail: string }).detail).toContain(duplicatedTitle);
        sentinels.assertAbsentFromError(violation);
        sentinels.assertAbsentFromLogRecords(transport.records());
    });
});
