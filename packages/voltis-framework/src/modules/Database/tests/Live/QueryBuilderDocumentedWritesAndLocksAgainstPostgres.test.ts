import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { ColumnDecryptionError } from "#voltis/modules/Database/Errors/ColumnDecryptionError";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { UnrepresentableNumericValueError } from "#voltis/modules/Database/Errors/UnrepresentableNumericValueError";
import { backendStates, waitUntil, withLiveManager } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { bigint } from "#voltis/modules/Database/Schema/Helpers/bigint";
import { count } from "#voltis/modules/Database/Query/Helpers/count";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { exists } from "#voltis/modules/Database/Query/Helpers/exists";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { rowNumber } from "#voltis/modules/Database/Query/Helpers/rowNumber";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";

/**
 * The PostgreSQL behaviours the query-builder WRITE, LOCK and CURSOR
 * pages and the schema DECLARATION page state as the server's own
 * rules — `locking.md`, `upserts-and-merge.md`, `streaming.md`,
 * `chunking.md` and `schema/declaring-tables.md` — each pinned against
 * a real server so a page can never drift from what Postgres does. The
 * builder emits the statement; the server decides that a lock cannot
 * sit beside an aggregate, which `merge` arm wins, what a skipped
 * upsert row counts for, what a suspended cursor holds, and what a
 * declaration that disagrees with the table produces. Every case names
 * the page that makes the claim and reaches the behaviour through the
 * builder where the page's example does.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "qb_doc_writes" });

const APPLICATION_NAME = "voltis-live-qb-documented-writes";
const RIVAL_APPLICATION_NAME = "voltis-live-qb-documented-writes-rival";

/** Unique over (email, team_id) — the two-column arbiter the inference cases need. */
const accounts = table("voltis_live_qb_docs_accounts", {
    id: serial().primaryKey(),
    email: text(),
    teamId: integer("team_id").default(0),
    score: integer().default(0),
});

const incoming = table("voltis_live_qb_docs_incoming", {
    id: serial().primaryKey(),
    email: text(),
    score: integer(),
});

const events = table("voltis_live_qb_docs_events", {
    id: serial().primaryKey(),
    value: integer(),
});

const audit = table("voltis_live_qb_docs_audit", {
    id: serial().primaryKey(),
    note: text(),
});

async function withConnection<ReturnType>(
    work: (connection: DatabaseConnection) => Promise<ReturnType>,
    options: { readonly applicationName?: string; readonly withEncryption?: boolean } = {}
): Promise<ReturnType>
{
    return await withLiveManager(
        harness,
        { applicationName: options.applicationName ?? APPLICATION_NAME, withEncryption: options.withEncryption ?? false },
        async (connection) => await work(connection)
    );
}

async function rowsOf(tableName: string): Promise<readonly Record<string, unknown>[]>
{
    return (await harness.adminExecute(`select * from ${tableName} order by id`)).rows;
}

function sqlStateOf(rejection: unknown): string | null
{
    expect(rejection).toBeInstanceOf(QueryExecutionError);

    return (rejection as QueryExecutionError).sqlState;
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw("set lock_timeout = '3s'");
    await harness.adminExecuteRaw(`
        create table voltis_live_qb_docs_accounts (
            id serial primary key,
            email text not null,
            team_id integer not null default 0,
            score integer not null default 0,
            unique (email, team_id)
        );
        create table voltis_live_qb_docs_incoming (
            id serial primary key,
            email text not null,
            score integer not null default 0
        );
        create table voltis_live_qb_docs_events (
            id serial primary key,
            value integer not null
        );
        create table voltis_live_qb_docs_audit (
            id serial primary key,
            note text not null
        );
    `);
});

beforeEach(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.adminExecuteRaw(`
        truncate voltis_live_qb_docs_accounts, voltis_live_qb_docs_incoming, voltis_live_qb_docs_events, voltis_live_qb_docs_audit restart identity;
        insert into voltis_live_qb_docs_events (value) values (10), (20), (30), (40), (50), (60);
    `);
});

afterAll(async () => {
    if (liveDatabaseTestsEnabled() === true)
    {
        await harness.adminExecuteRaw(`
            drop table if exists voltis_live_qb_docs_accounts;
            drop table if exists voltis_live_qb_docs_incoming;
            drop table if exists voltis_live_qb_docs_events;
            drop table if exists voltis_live_qb_docs_audit;
        `);
    }

    await harness.stop();
});

describe("documented PostgreSQL write, lock, cursor and declaration semantics against Postgres", () => {
    describe("locking.md — what the server refuses beside a lock, and the wrapped terminals that run", () => {
        liveTest("a row lock beside a group by is refused by the SERVER as 0A000 — the statement reaches it, the builder does not pre-empt it", async () => {
            // The refusal aborts the transaction, so it propagates out of
            // the callback (rolling the transaction back) and is caught here.
            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.transaction(
                        async (transaction) => await transaction.from(events).groupBy(events.value).select(events.value, count().as("n")).lockForUpdate().get()
                    )
                )
            );

            expect(sqlStateOf(rejection)).toBe("0A000");
        });

        liveTest("a row lock beside a window function is refused the same way", async () => {
            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.transaction(
                        async (transaction) => await transaction.from(events).select(events.id, rowNumber().over({ orderBy: [events.id.asc()] }).as("n")).lockForUpdate().get()
                    )
                )
            );

            expect(sqlStateOf(rejection)).toBe("0A000");
        });

        liveTest("count() and exists() on a locking select RUN — the lock is wrapped as a derived table rather than sat beside the aggregate", async () => {
            const { counted, present } = await withConnection(
                async (connection) => await connection.transaction(async (transaction) => ({
                    counted: await transaction.from(events).where(events.value.gte(30)).lockForUpdate().count(),
                    present: await transaction.from(events).where(events.value.gte(30)).lockForUpdate().exists(),
                }))
            );

            expect(counted).toBe(4);
            expect(present).toBe(true);
        });

        liveTest("`of` naming an OUTER query's table inside a correlated subquery compiles, and the server refuses it as 42P01", async () => {
            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.transaction(async (transaction) => {
                        const matching = transaction.from(events)
                            .where(events.id.eq(accounts.id))
                            .lockForUpdate({ of: [accounts] });

                        return await transaction.from(accounts).where(exists(matching)).get();
                    })
                )
            );

            expect(sqlStateOf(rejection)).toBe("42P01");
        });
    });

    describe("upserts-and-merge.md — merge arms", () => {
        liveTest("for each candidate row the server takes the FIRST arm whose match and condition hold, and no other", async () => {
            await harness.adminExecuteRaw(`
                insert into voltis_live_qb_docs_accounts (email, score) values ('ada@example.com', 1), ('bob@example.com', 9);
                insert into voltis_live_qb_docs_incoming (email) values ('ada@example.com'), ('bob@example.com');
            `);

            const conditionalFirst = await withConnection(
                async (connection) => await connection.merge(accounts)
                    .using(incoming, accounts.email.eq(incoming.email))
                    .whenMatched(accounts.score.lt(5)).thenUpdate({ score: 100 })
                    .whenMatched().thenUpdate({ score: 200 })
                    .execute()
            );

            expect(conditionalFirst).toBe(2);
            expect((await rowsOf("voltis_live_qb_docs_accounts")).map((row) => row["score"])).toEqual([100, 200]);

        });

        liveTest("a conditional arm placed AFTER an unconditional arm of the same match is refused by the server as unreachable (42601) — it could never win", async () => {
            await harness.adminExecuteRaw(`
                insert into voltis_live_qb_docs_accounts (email, score) values ('ada@example.com', 1);
                insert into voltis_live_qb_docs_incoming (email) values ('ada@example.com');
            `);

            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.merge(accounts)
                        .using(incoming, accounts.email.eq(incoming.email))
                        .whenMatched().thenUpdate({ score: 200 })
                        .whenMatched(accounts.score.lt(5)).thenUpdate({ score: 100 })
                        .execute()
                )
            );

            expect(sqlStateOf(rejection)).toBe("42601");
            expect((rejection as QueryExecutionError).message).toContain("unreachable WHEN clause");
            expect((await rowsOf("voltis_live_qb_docs_accounts")).map((row) => row["score"])).toEqual([1]);
        });

        liveTest("a source that matches one target row TWICE is a cardinality violation (21000) — the join keys must be unique", async () => {
            await harness.adminExecuteRaw(`
                insert into voltis_live_qb_docs_accounts (email, score) values ('ada@example.com', 1);
                insert into voltis_live_qb_docs_incoming (email, score) values ('ada@example.com', 5), ('ada@example.com', 6);
            `);

            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.merge(accounts)
                        .using(incoming, accounts.email.eq(incoming.email))
                        .whenMatched().thenUpdate({ score: incoming.score })
                        .execute()
                )
            );

            expect(sqlStateOf(rejection)).toBe("21000");
            expect((await rowsOf("voltis_live_qb_docs_accounts")).map((row) => row["score"])).toEqual([1]);
        });
    });

    describe("upserts-and-merge.md — on conflict", () => {
        liveTest("a row skipped by `do nothing` is not counted — execute() answers 0 for it and 1 for a row that landed", async () => {
            await harness.adminExecuteRaw("insert into voltis_live_qb_docs_accounts (email) values ('ada@example.com')");

            const { skipped, landed } = await withConnection(async (connection) => ({
                skipped: await connection.insert(accounts).values({ email: "ada@example.com", teamId: 0 }).onConflictDoNothing().execute(),
                landed: await connection.insert(accounts).values({ email: "grace@example.com", teamId: 0 }).onConflictDoNothing().execute(),
            }));

            expect(skipped).toBe(0);
            expect(landed).toBe(1);
            expect(await rowsOf("voltis_live_qb_docs_accounts")).toHaveLength(2);
        });

        liveTest("the arbiter is inferred over EXACTLY the listed columns — a subset of a composite unique index is refused as 42P10", async () => {
            const { partial, whole } = await withConnection(async (connection) => ({
                partial: await FailureCapture.rejection(
                    () => connection.insert(accounts).values({ email: "ada@example.com", teamId: 1 }).onConflict(accounts.email).doNothing().execute()
                ),
                whole: await connection.insert(accounts).values({ email: "ada@example.com", teamId: 1 }).onConflict(accounts.email, accounts.teamId).doNothing().execute(),
            }));

            expect(sqlStateOf(partial)).toBe("42P10");
            expect(whole).toBe(1);
        });

        liveTest("insert … on conflict do update is atomic per row: a proposal that finds its key taken by a transaction that commits a moment later takes the update arm", async () => {
            const outcome = await withConnection(async (connection) => {
                // A MANUAL handle: a callback transaction would be joined
                // ambiently by any same-named connection in its async
                // context, and the rival must be a second backend.
                const holder = await connection.beginTransaction();

                await holder.insert(accounts).values({ email: "carol@example.com", teamId: 0, score: 1 }).execute();

                const rival = withConnection(
                    async (other) => await other.insert(accounts)
                        .values({ email: "carol@example.com", teamId: 0, score: 5 })
                        .onConflict(accounts.email, accounts.teamId)
                        .doUpdate({ set: { score: 99 } })
                        .returning(accounts.score)
                        .first(),
                    { applicationName: RIVAL_APPLICATION_NAME }
                );

                // The rival blocks on the uncommitted key — visible to the
                // server as a lock wait — rather than failing with 23505.
                await waitUntil(
                    async () => (await backendStates(harness, RIVAL_APPLICATION_NAME)).some((backend) => backend.waitEventType === "Lock"),
                    "the rival's upsert is waiting on the uncommitted key",
                    10_000
                );

                await holder.commit();

                return await rival;
            });

            expect(outcome).toEqual({ score: 99 } as never);
            expect((await rowsOf("voltis_live_qb_docs_accounts")).map((row) => [row["email"], row["score"]])).toEqual([["carol@example.com", 99]]);
        }, 20_000);
    });

    describe("streaming.md — what a suspended cursor holds", () => {
        liveTest("between pulls the portal holds an AccessShareLock on the table it reads, and keeps its snapshot — a row committed mid-stream is never seen", async () => {
            const { modes, seen } = await withConnection(async (connection) => {
                const stream = connection.from(events).select(events.id).stream({ batchSize: 1 });
                const first = await stream.next();
                const [held] = await backendStates(harness, APPLICATION_NAME);
                const locks = await harness.adminExecute(
                    "select mode from pg_locks where pid = $1 and relation = 'voltis_live_qb_docs_events'::regclass",
                    [held.pid]
                );

                // Committed by a rival while the cursor is suspended:
                // outside the portal's snapshot, so the walk below must
                // end at the six rows that existed when it opened.
                await harness.adminExecute("insert into voltis_live_qb_docs_events (value) values (70)");

                let pulled = first.done === true ? 0 : 1;

                for (;;)
                {
                    const next = await stream.next();

                    if (next.done === true)
                    {
                        break;
                    }

                    pulled += 1;
                }

                return { modes: locks.rows.map((row) => String(row["mode"])), seen: pulled };
            });

            expect(modes).toContain("AccessShareLock");
            expect(seen).toBe(6);
            expect(await rowsOf("voltis_live_qb_docs_events")).toHaveLength(7);
        }, 15_000);
    });

    describe("chunking.md — every batch is its own statement", () => {
        // Regression: every batch sent the whole statement, so a write in
        // the query's with clause ran once per batch — as many times as
        // the data made batches.
        liveTest("a data-modifying CTE inside with() is refused by chunk(), before any SQL — every batch would run it again", async () => {
            const refusal = await withConnection(async (connection) => {
                const stamp = connection.insert(audit).values({ note: "batch" }).returning(audit.id).as("stamp");

                return await FailureCapture.rejection(async () =>
                    await connection.with(stamp).from(events).chunk(2, async (): Promise<void> => undefined)
                );
            });

            expect(refusal).toBeInstanceOf(QueryBuildError);
            expect((refusal as Error).message).toContain("chunk() runs the query once per batch");
            expect(await rowsOf("voltis_live_qb_docs_audit")).toHaveLength(0);
        });

        liveTest("stream() — the way the refusal names — runs that CTE once, however many round trips the rows take", async () => {
            const pulledIds = await withConnection(async (connection) => {
                const stamp = connection.insert(audit).values({ note: "stream" }).returning(audit.id).as("stamp");
                const ids: number[] = [];

                for await (const row of connection.with(stamp).from(events).orderBy(events.id.asc()).stream({ batchSize: 2 }))
                {
                    ids.push(row.id);
                }

                return ids;
            });

            // Six rows read two at a time: three round trips over one
            // cursor, one statement, one insert.
            expect(pulledIds).toEqual([1, 2, 3, 4, 5, 6]);
            expect(await rowsOf("voltis_live_qb_docs_audit")).toHaveLength(1);
        });

        liveTest("rows removed BEHIND the cursor shift nothing ahead, and a row removed before its batch is simply not there", async () => {
            const visited = await withConnection(async (connection) => {
                const ids: number[] = [];

                await connection.from(events).chunk(2, async (batch): Promise<void> => {
                    ids.push(...batch.map((row) => (row as { readonly id: number }).id));

                    if (ids.length === 2)
                    {
                        // Behind the cursor: the two rows just handed
                        // out. Ahead of it: row 5, which its batch will
                        // never find.
                        await harness.adminExecute("delete from voltis_live_qb_docs_events where id in (1, 2, 5)");
                    }
                });

                return ids;
            });

            expect(visited).toEqual([1, 2, 3, 4, 6]);
        });
    });

    describe("declaring-tables.md — a declaration that disagrees with the table", () => {
        liveTest("a table or a column the database does not have is the SERVER's error at run time — 42P01 and 42703", async () => {
            const missingTable = table("voltis_live_qb_docs_absent", { id: serial().primaryKey() });
            const missingColumn = table("voltis_live_qb_docs_events", { id: serial().primaryKey(), nope: integer() });

            const { tableRejection, columnRejection } = await withConnection(async (connection) => ({
                tableRejection: await FailureCapture.rejection(() => connection.from(missingTable).get()),
                columnRejection: await FailureCapture.rejection(() => connection.from(missingColumn).select(missingColumn.nope).get()),
            }));

            expect(sqlStateOf(tableRejection)).toBe("42P01");
            expect(sqlStateOf(columnRejection)).toBe("42703");
        });

        liveTest("a column declared under the WRONG type is not detected — the cell arrives as whatever the driver parsed, under a row type that says otherwise", async () => {
            const mistyped = table("voltis_live_qb_docs_events", { id: serial().primaryKey(), value: text() });

            const row = await withConnection(async (connection) => await connection.from(mistyped).select(mistyped.value).where(mistyped.id.eq(1)).first());

            // Declared `text()`, so the row type promises a string; the
            // driver parsed the integer column as a number and nothing
            // checked the two against each other.
            expect(typeof (row as { readonly value: unknown }).value).toBe("number");
        });

        liveTest("only a declared decode fails loud: asNumber() over text that is not an integer, and encrypted() over cells that are not its tokens", async () => {
            await harness.adminExecuteRaw("insert into voltis_live_qb_docs_audit (note) values ('not a number, not a token')");

            const decoded = table("voltis_live_qb_docs_audit", { id: serial().primaryKey(), note: bigint().asNumber() });
            const sealed = table("voltis_live_qb_docs_audit", { id: serial().primaryKey(), note: text().encrypted() });

            const decodeRejection = await withConnection(async (connection) => await FailureCapture.rejection(() => connection.from(decoded).select(decoded.note).first()));
            const decryptRejection = await withConnection(
                async (connection) => await FailureCapture.rejection(() => connection.from(sealed).select(sealed.note).first()),
                { withEncryption: true }
            );

            expect(decodeRejection).toBeInstanceOf(UnrepresentableNumericValueError);
            expect(decryptRejection).toBeInstanceOf(ColumnDecryptionError);
            expect((decryptRejection as ColumnDecryptionError).column).toBe("note");
        });
    });
});
