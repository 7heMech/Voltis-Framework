import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { ChunkBoundary } from "@voltis/modules/Database/Types/ChunkBoundary";
import { CursorProtection } from "@voltis/modules/Database/Types/CursorProtection";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { DatabaseRequestState } from "@voltis/modules/Database/Internal/DatabaseRequestState";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { PostgresDriver } from "@voltis/modules/Database/Drivers/Postgres/PostgresDriver";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import type { Cursor } from "@voltis/modules/Database/Query/Execution/Types/Cursor";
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
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness();

const events = table("voltis_live_keyset_events", {
    id: serial().primary(),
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
        new PostgresDriver()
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
});

afterAll(async () => {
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
