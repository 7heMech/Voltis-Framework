import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { ChunkBoundary } from "@voltis/modules/Database/Types/ChunkBoundary";
import { InvalidCursorError } from "@voltis/modules/Database/Errors/InvalidCursorError";
import { CursorDirectionError } from "@voltis/modules/Database/Errors/CursorDirectionError";
import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { captureRejection, withLiveManager } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { date } from "@voltis/modules/Database/Schema/Helpers/date";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { time } from "@voltis/modules/Database/Schema/Helpers/time";
import { timestamp } from "@voltis/modules/Database/Schema/Helpers/timestamp";
import type { MakeEncryptionManagerOverrides } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import { CursorProtection } from "@voltis/modules/Pagination/Enums/CursorProtection";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { makePaginationSettings } from "@voltis/modules/Testing/Internal/Pagination/PaginationTestServices";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { PostgresDriver } from "@voltis/modules/Database/Drivers/Postgres/PostgresDriver";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import type { Cursor } from "@voltis/modules/Pagination/Types/Cursor";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";

/**
 * The keyset walks proven against a real PostgreSQL server at the one
 * precision the fast tier cannot reach: `timestamptz` holds
 * microseconds, the datetime primitives hold milliseconds, and a
 * boundary that lost its microseconds walked wrong in both directions
 * — descending, the rows sharing the boundary's millisecond were
 * SKIPPED; ascending, the boundary row was RETURNED AGAIN; and a
 * `chunk()` keyed on such a column could re-derive the same truncated
 * boundary forever. The boundary now travels as the server's own text,
 * so every row is visited exactly once.
 *
 * The rest of the file is the pagination surface at large, where the
 * answers are also the server's: which rows a walk visits when the
 * table moves under it, what a join does to the key's uniqueness, and
 * what an ordering has to promise before a keyset walk will accept
 * it.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness();

const events = table("voltis_live_keyset_events", {
    id: serial().primaryKey(),
    createdAt: timestamptz("created_at"),
});

/**
 * Seven rows, inserted out of time order so id order and time order
 * disagree. Four share the millisecond `12:00:00.123` at different
 * microseconds — the shape that made the truncated boundary skip or
 * repeat — one sits in the next millisecond, one well after, one well
 * before.
 */
const SEEDED_TIMESTAMPS: readonly string[] = [
    "2026-01-01 12:00:00.200000+00", // id 1
    "2026-01-01 12:00:00.123456+00", // id 2
    "2026-01-01 12:00:00.123459+00", // id 3
    "2026-01-01 12:00:00.124000+00", // id 4
    "2026-01-01 12:00:00.123457+00", // id 5
    "2026-01-01 12:00:00.123458+00", // id 6
    "2026-01-01 11:00:00.000000+00", // id 7
];

/** Every id by `(created_at, id)` descending — what a complete walk must reproduce. */
const IDS_NEWEST_FIRST: readonly number[] = [1, 4, 3, 6, 5, 2, 7];

/** A walk that never terminates is the regression; the cap turns it into a failure instead of a hung suite. */
const MAX_STEPS = 20;

/** The cursor a page must carry for the case to continue — a missing one is the case's own failure, named. */
function requireCursor(cursor: Cursor | null, description: string): Cursor
{
    if (cursor === null)
    {
        throw new Error(`expected ${description}, but the page carried none`);
    }

    return cursor;
}

async function withLiveConnection<ReturnType>(work: (connection: DatabaseConnection) => Promise<ReturnType>): Promise<ReturnType>
{
    const container = createTestServiceContainer();

    container.registerFrameworkRequestScopedFactory(
        DatabaseRequestState,
        () => new DatabaseRequestState(),
        "DatabaseRequestState"
    );

    const manager = new DatabaseManager(
        {
            default: "primary",
            bootCheck: "off",
            connections: { primary: harness.connectionConfigEntry({ applicationName: "voltis-live-keyset" }) },
        },
        container,
        "voltis-live-tests",
        new PostgresDriver(),
        makePaginationSettings()
    );

    try
    {
        return await work(manager.connection());
    }
    finally
    {
        await manager.shutdown();
    }
}

/** Every id a forward keyset walk visits, page by page, until the walk says there is nothing ahead. */
async function walkForward(connection: DatabaseConnection, size: number, newestFirst: boolean): Promise<readonly number[]>
{
    const ordered = newestFirst ? events.createdAt.desc() : events.createdAt.asc();
    const visited: number[] = [];
    let after: Cursor | undefined;

    for (let step = 0; step < MAX_STEPS; step += 1)
    {
        const page = await connection.from(events).orderBy(ordered).paginate({
            size,
            cursor: CursorProtection.Plain,
            ...(after === undefined ? {} : { after }),
        });

        visited.push(...page.items.map((item) => item.id));

        if (page.nextCursor === null)
        {
            return visited;
        }

        after = page.nextCursor;
    }

    throw new Error(`the keyset walk did not terminate within ${MAX_STEPS} pages — it visited ${visited.join(", ")}`);
}

/** The wider surface's own rows: four members, ordered the same way by every key they carry. */
const members = table("voltis_live_keyset_members", {
    id: serial().primaryKey(),
    name: text(),
    nullableScore: integer("nullable_score").nullable(),
    onDate: date("on_date"),
    atTime: time("at_time"),
    localAt: timestamp("local_at"),
});

const posts = table("voltis_live_keyset_posts", {
    id: serial().primaryKey(),
    memberId: integer("member_id"),
});

const PREVIOUS_KEY = `base64:${Buffer.alloc(32, 0x11).toString("base64")}`;
const CURRENT_KEY = `base64:${Buffer.alloc(32, 0x22).toString("base64")}`;

/** A connection whose codec can mint protected cursors — the plain-mode helper above needs no Encryption module. */
async function withProtectedConnection<ReturnType>(
    work: (connection: DatabaseConnection) => Promise<ReturnType>,
    encryptionOverrides: MakeEncryptionManagerOverrides = {}
): Promise<ReturnType>
{
    return await withLiveManager(
        harness,
        { applicationName: "voltis-live-keyset-pagination", encryptionOverrides },
        async (connection) => await work(connection)
    );
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw(
        `create table ${events.$name} (id serial primary key, created_at timestamptz not null)`
    );

    for (const timestamp of SEEDED_TIMESTAMPS)
    {
        await harness.adminExecute(`insert into ${events.$name} (created_at) values ($1::timestamptz)`, [timestamp]);
    }

    await harness.adminExecuteRaw(`
        create table voltis_live_keyset_members (
            id serial primary key,
            name text not null,
            nullable_score integer null,
            on_date date not null,
            at_time time not null,
            local_at timestamp not null
        );
        create table voltis_live_keyset_posts (
            id serial primary key,
            member_id integer not null
        );
    `);
});

beforeEach(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    // The pagination cases move the table on purpose, so each one
    // starts from the same four rows.
    await harness.adminExecuteRaw(`
        truncate voltis_live_keyset_members, voltis_live_keyset_posts;
        insert into voltis_live_keyset_members (id, name, nullable_score, on_date, at_time, local_at) values
            (1, 'ada',   null, '2026-01-01', '09:00', '2026-01-01 09:00'),
            (2, 'brian', 20,   '2026-01-02', '10:00', '2026-01-02 10:00'),
            (3, 'cara',  null, '2026-01-03', '11:00', '2026-01-03 11:00'),
            (4, 'dev',   40,   '2026-01-04', '12:00', '2026-01-04 12:00');
        insert into voltis_live_keyset_posts (id, member_id) values (1, 1), (2, 1), (3, 2);
    `);
});

afterAll(async () => {
    if (liveDatabaseTestsEnabled() === true)
    {
        await harness.adminExecuteRaw(`
            drop table if exists ${events.$name};
            drop table if exists voltis_live_keyset_members;
            drop table if exists voltis_live_keyset_posts;
        `);
    }

    await harness.stop();
});

describe("keyset walks over a microsecond timestamptz ordering", () => {
    liveTest("Regression: a descending paginate() visits every row exactly once — the rows sharing the boundary's millisecond are no longer skipped", async () => {
        const visited = await withLiveConnection((connection) => walkForward(connection, 2, true));

        expect(visited).toEqual(IDS_NEWEST_FIRST);
    });

    liveTest("Regression: an ascending paginate() visits every row exactly once — the boundary row is no longer returned again", async () => {
        const visited = await withLiveConnection((connection) => walkForward(connection, 2, false));

        expect(visited).toEqual([...IDS_NEWEST_FIRST].reverse());
    });

    liveTest("a page boundary that falls inside a shared millisecond splits it exactly: the next page starts at the very next microsecond", async () => {
        const [firstPage, secondPage] = await withLiveConnection(async (connection) =>
        {
            const first = await connection.from(events).orderBy(events.createdAt.desc()).paginate({ size: 3, cursor: CursorProtection.Plain });
            const second = await connection.from(events).orderBy(events.createdAt.desc()).paginate({
                size: 3,
                cursor: CursorProtection.Plain,
                after: requireCursor(first.nextCursor, "a next cursor after page one"),
            });

            return [first, second];
        });

        // The boundary is id 3 at .123459; the next row is id 6 at .123458,
        // one microsecond earlier — exactly what a millisecond boundary lost.
        expect(firstPage.items.map((item) => item.id)).toEqual([1, 4, 3]);
        expect(secondPage.items.map((item) => item.id)).toEqual([6, 5, 2]);
    });

    liveTest("walking back with `before` from the second page reproduces the first page exactly", async () => {
        const [firstPage, walkedBack] = await withLiveConnection(async (connection) =>
        {
            const query = connection.from(events).orderBy(events.createdAt.desc());
            const first = await query.paginate({ size: 3, cursor: CursorProtection.Plain });
            const second = await query.paginate({
                size: 3,
                cursor: CursorProtection.Plain,
                after: requireCursor(first.nextCursor, "a next cursor after page one"),
            });
            const back = await query.paginate({
                size: 3,
                cursor: CursorProtection.Plain,
                before: requireCursor(second.previousCursor, "a previous cursor on page two"),
            });

            return [first, back];
        });

        expect(walkedBack.items.map((item) => item.id)).toEqual(firstPage.items.map((item) => item.id));
    });

    liveTest("Regression: chunk({ by: [createdAt, id] }) terminates and visits every row exactly once — it no longer re-derives the same truncated boundary forever", async () => {
        const visited = await withLiveConnection(async (connection) =>
        {
            const ids: number[] = [];
            let batches = 0;

            for await (const batch of connection.from(events).chunk(2, { by: [events.createdAt, events.id], boundary: ChunkBoundary.Fixed }))
            {
                ids.push(...batch.map((row) => row.id));
                batches += 1;

                if (batches > MAX_STEPS)
                {
                    throw new Error(`the chunk walk did not terminate within ${MAX_STEPS} batches — it visited ${ids.join(", ")}`);
                }
            }

            return ids;
        });

        expect(visited).toEqual([...IDS_NEWEST_FIRST].reverse());
    });
});

describe("the pagination surface at large", () => {
    describe("cursor protection", () => {
        liveTest.each([
            ["signed", CursorProtection.Signed],
            ["encrypted", CursorProtection.Encrypted],
        ])("a %s cursor walks forward and back over real rows exactly as a plain one does", async (_label, protection) => {
            await withProtectedConnection(async (connection) => {
                const first = await connection.from(members).orderBy(members.name.asc(), members.id.asc())
                    .paginate({ size: 2, cursor: protection });
                const second = await connection.from(members).orderBy(members.name.asc(), members.id.asc())
                    .paginate({ size: 2, cursor: protection, after: requireCursor(first.nextCursor, "a next cursor") });
                const back = await connection.from(members).orderBy(members.name.asc(), members.id.asc())
                    .paginate({ size: 2, cursor: protection, before: requireCursor(second.previousCursor, "a previous cursor") });

                expect(first.items.map((item) => item.id)).toEqual([1, 2]);
                expect(second.items.map((item) => item.id)).toEqual([3, 4]);
                expect(back.items.map((item) => item.id)).toEqual(first.items.map((item) => item.id));
            });
        }, 15_000);

        liveTest("an encrypted cursor discloses nothing about the row it points at", async () => {
            await withProtectedConnection(async (connection) => {
                const page = await connection.from(members).orderBy(members.name.asc(), members.id.asc())
                    .paginate({ size: 1, cursor: CursorProtection.Encrypted });

                expect(page.nextCursor).not.toContain("ada");
                expect(Buffer.from(page.nextCursor as string, "base64url").toString("utf8")).not.toContain("ada");
            });
        }, 15_000);
    });

    describe("the page classes over real rows", () => {
        liveTest("a numbered page's derived facts agree with the query's own count, and toJSON() is the envelope a response writes", async () => {
            await withProtectedConnection(async (connection) => {
                const total = await connection.from(members).count();
                const page = await connection.from(members).orderBy(members.name.asc(), members.id.asc())
                    .paginateByOffset({ page: 2, size: 2, withTotal: true });

                expect(page.total).toBe(total);
                expect(page.lastPage).toBe(Math.ceil(total / 2));
                expect(page.from).toBe(3);
                expect(page.to).toBe(2 + page.count);
                expect(page.hasPrevious).toBe(true);
                expect(page.toJSON()).toEqual({
                    data: page.items,
                    meta: {
                        page: 2,
                        size: 2,
                        count: page.count,
                        total: total,
                        lastPage: page.lastPage,
                        from: 3,
                        to: page.to,
                        hasNext: page.hasNext,
                        hasPrevious: true,
                    },
                });
            });
        }, 15_000);
    });

    describe("the flags and the cursors agree", () => {
        liveTest("a page reached PAST the end comes back empty, carrying an inclusive cursor to the page it came from", async () => {
            // Without the inclusive cursor a consumer that walked one
            // page too far could not walk back to what it had.
            await withProtectedConnection(async (connection) => {
                const last = await connection.from(members).orderBy(members.id.asc())
                    .paginate({ size: 2, cursor: CursorProtection.Plain });

                expect(last.hasNext).toBe(true);

                // The rows that were ahead are gone by the time the
                // consumer follows the cursor — the realistic way a
                // page comes back empty.
                await harness.adminExecute("delete from voltis_live_keyset_members where id > 2");

                const past = await connection.from(members).orderBy(members.id.asc()).paginate({
                    size: 2,
                    cursor: CursorProtection.Plain,
                    after: requireCursor(last.nextCursor, "a next cursor"),
                });

                expect(past.items).toEqual([]);
                expect(past.hasPrevious).toBe(true);
                expect(past.previousCursor).not.toBeNull();

                const backAgain = await connection.from(members).orderBy(members.id.asc()).paginate({
                    size: 2,
                    cursor: CursorProtection.Plain,
                    before: requireCursor(past.previousCursor, "an inclusive previous cursor"),
                });

                // Inclusive: the boundary row is part of the page it
                // hands back, so nothing is lost walking back.
                expect(backAgain.items.map((item) => item.id)).toEqual(last.items.map((item) => item.id));
            });
        }, 15_000);

        liveTest("a nextCursor handed to `before` is refused by NAME — a cursor's direction is load-bearing", async () => {
            await withProtectedConnection(async (connection) => {
                const first = await connection.from(members).orderBy(members.id.asc())
                    .paginate({ size: 2, cursor: CursorProtection.Plain });
                const rejection = await captureRejection(
                    () => connection.from(members).orderBy(members.id.asc()).paginate({
                        size: 2,
                        cursor: CursorProtection.Plain,
                        before: requireCursor(first.nextCursor, "a next cursor"),
                    })
                );

                expect(rejection).toBeInstanceOf(CursorDirectionError);
                expect(rejection).toBeInstanceOf(QueryBuildError);
                expect((rejection as CursorDirectionError).givenAs).toBe("before");
                expect((rejection as CursorDirectionError).mintedAs).toBe("after");
                expect((rejection as Error).message).toContain("minted as a nextCursor");
            });
        }, 15_000);
    });

    describe("a cursor is bound to the query's SHAPE, not to one evaluation of it", () => {
        liveTest("a moving filter VALUE keeps a cursor valid — the shape is what was hashed", async () => {
            await withProtectedConnection(async (connection) => {
                const first = await connection.from(members).where(members.id.gt(0)).orderBy(members.id.asc())
                    .paginate({ size: 2, cursor: CursorProtection.Plain });

                // A different bound value, the same shape.
                const second = await connection.from(members).where(members.id.gt(1)).orderBy(members.id.asc())
                    .paginate({
                        size: 2,
                        cursor: CursorProtection.Plain,
                        after: requireCursor(first.nextCursor, "a next cursor"),
                    });

                expect(second.items.map((item) => item.id)).toEqual([3, 4]);
            });
        }, 15_000);

        liveTest("a changed filter SHAPE refuses the cursor — the rows it points into are not the same set", async () => {
            await withProtectedConnection(async (connection) => {
                const first = await connection.from(members).where(members.id.gt(0)).orderBy(members.id.asc())
                    .paginate({ size: 2, cursor: CursorProtection.Plain });
                const rejection = await captureRejection(
                    () => connection.from(members).where(members.name.ne("nobody")).orderBy(members.id.asc()).paginate({
                        size: 2,
                        cursor: CursorProtection.Plain,
                        after: requireCursor(first.nextCursor, "a next cursor"),
                    })
                );

                expect(rejection).toBeInstanceOf(InvalidCursorError);
            });
        }, 15_000);

        liveTest.each([
            ["another scope", "tenant-b"],
            ["no scope at all", undefined],
        ])("a cursor minted under one scope is refused under %s", async (_label, scope) => {
            await withProtectedConnection(async (connection) => {
                const first = await connection.from(members).orderBy(members.id.asc())
                    .paginate({ size: 2, cursor: CursorProtection.Plain, scope: "tenant-a" });
                const rejection = await captureRejection(
                    () => connection.from(members).orderBy(members.id.asc()).paginate({
                        size: 2,
                        cursor: CursorProtection.Plain,
                        after: requireCursor(first.nextCursor, "a next cursor"),
                        ...(scope === undefined ? {} : { scope }),
                    })
                );

                expect(rejection).toBeInstanceOf(InvalidCursorError);
            });
        }, 15_000);
    });

    describe("key rotation", () => {
        liveTest("a walk started before a rotation continues under a manager that carries the old key", async () => {
            const first = await withProtectedConnection(
                async (connection) => await connection.from(members).orderBy(members.id.asc())
                    .paginate({ size: 2, cursor: CursorProtection.Encrypted }),
                { appKey: PREVIOUS_KEY }
            );

            const second = await withProtectedConnection(
                async (connection) => await connection.from(members).orderBy(members.id.asc()).paginate({
                    size: 2,
                    cursor: CursorProtection.Encrypted,
                    after: requireCursor(first.nextCursor, "a next cursor"),
                }),
                { appKey: CURRENT_KEY, previousKeys: [PREVIOUS_KEY] }
            );

            expect(second.items.map((item) => item.id)).toEqual([3, 4]);
        }, 15_000);

        liveTest("a cursor minted under a key the reader has never held is refused", async () => {
            const first = await withProtectedConnection(
                async (connection) => await connection.from(members).orderBy(members.id.asc())
                    .paginate({ size: 2, cursor: CursorProtection.Encrypted }),
                { appKey: PREVIOUS_KEY }
            );

            const rejection = await withProtectedConnection(
                async (connection) => await captureRejection(
                    () => connection.from(members).orderBy(members.id.asc()).paginate({
                        size: 2,
                        cursor: CursorProtection.Encrypted,
                        after: requireCursor(first.nextCursor, "a next cursor"),
                    })
                ),
                { appKey: CURRENT_KEY }
            );

            expect(rejection).toBeInstanceOf(InvalidCursorError);
        }, 15_000);
    });

    describe("joins", () => {
        liveTest("an inner join walks every joined ROW once — the joined table's key rides as a tie-breaker", async () => {
            await withProtectedConnection(async (connection) => {
                const visited: string[] = [];
                let after: Cursor | undefined;

                for (let step = 0; step < MAX_STEPS; step += 1)
                {
                    const page = await connection
                        .from(members)
                        .innerJoin(posts, posts.memberId.eq(members.id as never))
                        .select(members.id.as("memberId"), posts.id.as("postId"))
                        .orderBy(members.id.asc())
                        .paginate({ size: 2, cursor: CursorProtection.Plain, ...(after === undefined ? {} : { after }) });

                    visited.push(...page.items.map((item) => `${item.memberId}:${item.postId}`));

                    if (page.nextCursor === null)
                    {
                        break;
                    }

                    after = page.nextCursor;
                }

                // One member has two posts, so the member key alone
                // would not be unique in the joined result.
                expect(visited).toEqual(["1:1", "1:2", "2:3"]);
                expect(new Set(visited).size).toBe(visited.length);
            });
        }, 15_000);

        liveTest("a LEFT join keyed on the joined table's primary key walks the null side without losing rows", async () => {
            await withProtectedConnection(async (connection) => {
                const page = await connection
                    .from(members)
                    .leftJoin(posts, posts.id.eq(members.id as never))
                    .select(members.id.as("memberId"))
                    .orderBy(members.id.asc())
                    .paginate({ size: 10, cursor: CursorProtection.Plain });

                expect(page.items.map((item) => item.memberId)).toEqual([1, 2, 3, 4]);
            });
        }, 15_000);

        liveTest("a LEFT join whose on() does not pin the joined key is refused, naming what it cannot verify", async () => {
            await withProtectedConnection(async (connection) => {
                const rejection = await captureRejection(
                    () => connection
                        .from(members)
                        .leftJoin(posts, posts.memberId.eq(members.id as never))
                        .select(members.id.as("memberId"))
                        .orderBy(members.id.asc())
                        .paginate({ size: 2, cursor: CursorProtection.Plain })
                );

                expect(rejection).toBeInstanceOf(QueryBuildError);
                expect((rejection as Error).message).toContain("does not pin every column of");
            });
        }, 15_000);
    });

    describe("what each walk demands of its ordering", () => {
        liveTest("paginate() refuses a NULLABLE ordering, while paginateByOffset() walks the same one", async () => {
            // Row comparison against NULL loses rows silently, which is
            // why the keyset walk refuses it; an offset walk needs only
            // determinism, so the same ordering is fine there.
            await withProtectedConnection(async (connection) => {
                const rejection = await captureRejection(
                    () => connection.from(members).orderBy(members.nullableScore.asc())
                        .paginate({ size: 2, cursor: CursorProtection.Plain })
                );

                expect(rejection).toBeInstanceOf(QueryBuildError);
                expect((rejection as Error).message).toContain("coalesce");

                const offsetPage = await connection.from(members).orderBy(members.nullableScore.asc())
                    .paginateByOffset({ page: 1, size: 2 });

                expect(offsetPage.items).toHaveLength(2);
            });
        }, 15_000);

        liveTest("paginateByOffset() reports a total only when asked, and counts the whole set", async () => {
            await withProtectedConnection(async (connection) => {
                const withoutTotal = await connection.from(members).orderBy(members.id.asc()).paginateByOffset({ page: 1, size: 2 });
                const withTotal = await connection.from(members).orderBy(members.id.asc())
                    .paginateByOffset({ page: 2, size: 2, withTotal: true });

                expect(withoutTotal.total).toBeNull();
                expect(withoutTotal.hasNext).toBe(true);
                expect(withTotal.total).toBe(4);
                expect(withTotal.hasPrevious).toBe(true);
                expect(withTotal.items.map((item) => item.id)).toEqual([3, 4]);
            });
        }, 15_000);
    });

    describe("a walk under a moving table", () => {
        liveTest("rows a rival inserts BEHIND the cursor neither repeat nor shift what is still ahead", async () => {
            await withProtectedConnection(async (connection) => {
                const first = await connection.from(members).orderBy(members.id.asc())
                    .paginate({ size: 2, cursor: CursorProtection.Plain });

                // A row inserted with a key BELOW the cursor: an offset
                // walk would shift the window and repeat a row here.
                await harness.adminExecute(
                    "insert into voltis_live_keyset_members (id, name, on_date, at_time, local_at) values (0, 'aaron', '2026-01-01', '09:00', '2026-01-01 09:00')"
                );

                const second = await connection.from(members).orderBy(members.id.asc()).paginate({
                    size: 2,
                    cursor: CursorProtection.Plain,
                    after: requireCursor(first.nextCursor, "a next cursor"),
                });

                expect(first.items.map((item) => item.id)).toEqual([1, 2]);
                expect(second.items.map((item) => item.id)).toEqual([3, 4]);
            });
        }, 15_000);
    });

    describe("chunk() holds nothing between batches", () => {
        liveTest("the pool is idle between batches — a walk is a sequence of statements, never an open cursor", async () => {
            await withProtectedConnection(async (connection) => {
                const inUseDuringBatches: number[] = [];

                await connection.from(members).chunk(2, async (): Promise<void> => {
                    inUseDuringBatches.push(connection.stats().write.inUse);
                });

                expect(inUseDuringBatches.length).toBeGreaterThan(1);
                expect(inUseDuringBatches.every((inUse) => inUse === 0)).toBe(true);
            });
        }, 15_000);

        liveTest("an OPEN boundary picks up rows a consumer inserts ahead of it, and still terminates", async () => {
            await withProtectedConnection(async (connection) => {
                const visited: number[] = [];
                let insertedOnce = false;

                await connection.from(members).chunk(2, async (rows): Promise<void> => {
                    visited.push(...rows.map((row) => row.id));

                    if (insertedOnce === false)
                    {
                        insertedOnce = true;
                        await harness.adminExecute(
                            "insert into voltis_live_keyset_members (id, name, on_date, at_time, local_at) values (99, 'zoe', '2026-01-01', '09:00', '2026-01-01 09:00')"
                        );
                    }
                }, { boundary: ChunkBoundary.Open });

                expect(visited).toContain(99);
                expect(new Set(visited).size).toBe(visited.length);
            });
        }, 15_000);
    });

    describe("typed keys walk exactly", () => {
        liveTest.each([
            ["a date key", "onDate"],
            ["a time key", "atTime"],
            ["a zone-free timestamp key", "localAt"],
        ])("%s visits every row once, in the server's own order", async (_label, keyName) => {
            await withProtectedConnection(async (connection) => {
                const key = keyName === "onDate" ? members.onDate : keyName === "atTime" ? members.atTime : members.localAt;
                const visited: number[] = [];
                let after: Cursor | undefined;

                for (let step = 0; step < MAX_STEPS; step += 1)
                {
                    const page = await connection.from(members).orderBy(key.asc(), members.id.asc()).paginate({
                        size: 2,
                        cursor: CursorProtection.Plain,
                        ...(after === undefined ? {} : { after }),
                    });

                    visited.push(...page.items.map((item) => item.id));

                    if (page.nextCursor === null)
                    {
                        break;
                    }

                    after = page.nextCursor;
                }

                expect(visited).toEqual([1, 2, 3, 4]);
            });
        }, 15_000);
    });
});
