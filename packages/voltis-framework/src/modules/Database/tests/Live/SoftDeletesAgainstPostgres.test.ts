import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { foreignId } from "#voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { softDeletes } from "#voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { withLiveManager } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * The query builder's soft-delete filter as PostgreSQL evaluates it:
 * every join kind keeps its meaning with retired rows left out — an
 * inner join drops them, a left join keeps a parent whose children are
 * all retired, a right join keeps a child whose parent is, a full join
 * hides them on both sides and a cross join pairs live rows alone —
 * `onlyTrashed()` keeps retired parents with their retired children,
 * `withTrashed()` named for one table lets that table's rows in alone,
 * and a purge `delete()` reaches a retired row, since a write's own
 * table is never filtered.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

// The manager `withLiveManager` builds logs its shutdown.
ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "soft_deletes" });

const authors = table("voltis_live_soft_authors", { id: idPrimaryKey(), name: text(), ...softDeletes() }, { softDeletes: true });
const books = table("voltis_live_soft_books", {
    id: idPrimaryKey(),
    authorId: foreignId((): ReferencedColumn => authors.id).nullable(),
    title: text(),
    ...softDeletes(),
}, { softDeletes: true });

async function withConnection<ResultType>(applicationName: string, work: (connection: DatabaseConnection) => Promise<ResultType>): Promise<ResultType>
{
    return await withLiveManager(harness, { applicationName: applicationName, withEncryption: false }, work);
}

/** Each joined row as its author's name and its book's title, either null where the join filled it. */
function pairsOf(rows: readonly { readonly author: string | null; readonly book: string | null }[]): readonly (readonly [string | null, string | null])[]
{
    return rows.map((row) => [row.author, row.book] as const);
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    // Ann and Cat are live, Bob and Dee retired. Ann has a live book and
    // a retired one, Cat a retired one alone, Bob a live book and a
    // retired one, and Dee none; and one live book has no author.
    await harness.adminExecuteRaw(`
        create table voltis_live_soft_authors (
            id bigint generated always as identity primary key,
            name text not null,
            deleted_at timestamptz(3)
        );
        create table voltis_live_soft_books (
            id bigint generated always as identity primary key,
            author_id bigint references voltis_live_soft_authors (id),
            title text not null,
            deleted_at timestamptz(3)
        );
        insert into voltis_live_soft_authors (id, name, deleted_at) overriding system value
            values (1, 'Ann', null), (2, 'Bob', now()), (3, 'Cat', null), (4, 'Dee', now());
        insert into voltis_live_soft_books (id, author_id, title, deleted_at) overriding system value values
            (10, 1, 'Ann, live', null),
            (11, 1, 'Ann, retired', now()),
            (12, 2, 'Bob, live', null),
            (13, null, 'Nobody, live', null),
            (14, 3, 'Cat, retired', now()),
            (15, 2, 'Bob, retired', now());
    `);
});

afterAll(async () => {
    await harness.stop();
});

describe("the soft-delete filter against voltis_test", () => {
    liveTest("every join kind keeps its meaning with retired rows left out", async () => {
        const joined = await withConnection("voltis-live-soft-joins", async (connection) =>
        {
            const projection = [authors.name.as("author"), books.title.as("book")] as const;
            const joinsBook = books.authorId.eq(authors.id);

            return {
                inner: await connection.from(authors).innerJoin(books, joinsBook).select(...projection).orderBy(books.id.asc()).get(),
                left: await connection.from(authors).leftJoin(books, joinsBook).select(...projection).orderBy(authors.id.asc(), books.id.asc()).get(),
                right: await connection.from(authors).rightJoin(books, joinsBook).select(...projection).orderBy(books.id.asc()).get(),
                full: await connection.from(authors).fullJoin(books, joinsBook).select(...projection).orderBy(books.id.asc(), authors.id.asc()).get(),
                crossCount: await connection.from(authors).crossJoin(books).count(),
            };
        });

        // Inner: live authors with their live books.
        expect(pairsOf(joined.inner)).toEqual([["Ann", "Ann, live"]]);
        // Left: Cat's only book is retired, and Cat is still listed.
        expect(pairsOf(joined.left)).toEqual([["Ann", "Ann, live"], ["Cat", null]]);
        // Right: Bob is retired, and his live book is still listed.
        expect(pairsOf(joined.right)).toEqual([["Ann", "Ann, live"], [null, "Bob, live"], [null, "Nobody, live"]]);
        // Full: both, and nothing retired on either side.
        expect(pairsOf(joined.full)).toEqual([["Ann", "Ann, live"], [null, "Bob, live"], [null, "Nobody, live"], ["Cat", null]]);
        // Cross: two live authors by three live books.
        expect(joined.crossCount).toBe(6);
    });

    liveTest("onlyTrashed() keeps the retired parents with their retired children, and withTrashed() named for one table lets that table's rows in alone", async () => {
        const joined = await withConnection("voltis-live-soft-opt-outs", async (connection) =>
        {
            const projection = [authors.name.as("author"), books.title.as("book")] as const;
            const joinsBook = books.authorId.eq(authors.id);

            return {
                onlyRetired: await connection.from(authors).leftJoin(books, joinsBook).select(...projection).onlyTrashed()
                    .orderBy(authors.id.asc(), books.id.asc()).get(),
                withRetiredBooks: await connection.from(authors).leftJoin(books, joinsBook).select(...projection).withTrashed(books)
                    .orderBy(authors.id.asc(), books.id.asc()).get(),
            };
        });

        // Dee, retired with no book at all, stands with the join's nulls.
        expect(pairsOf(joined.onlyRetired)).toEqual([["Bob", "Bob, retired"], ["Dee", null]]);
        expect(pairsOf(joined.withRetiredBooks)).toEqual([
            ["Ann", "Ann, live"],
            ["Ann", "Ann, retired"],
            ["Cat", "Cat, retired"],
        ]);
    });

    liveTest("a purge delete() reaches a retired row, since a write's own table is never filtered", async () => {
        const deleted = await withConnection("voltis-live-soft-purge", async (connection) =>
            await connection.delete(books).where(books.id.eq(11)).execute());

        expect(deleted).toBe(1);
        expect((await harness.adminExecute("select count(*) as remaining from voltis_live_soft_books where id = 11")).rows).toEqual([{ remaining: "0" }]);
    });
});
