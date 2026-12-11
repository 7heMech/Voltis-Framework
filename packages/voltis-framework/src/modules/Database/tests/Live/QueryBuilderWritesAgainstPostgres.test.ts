import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { DB } from "#voltis/modules/Database/DB";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { TransactionAbortedError } from "#voltis/modules/Database/Errors/TransactionAbortedError";
import { UniqueViolationError } from "#voltis/modules/Database/Errors/UniqueViolationError";
import { UnrestrictedWriteError } from "#voltis/modules/Database/Errors/UnrestrictedWriteError";
import { backendStates, withLiveManager } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { excluded } from "#voltis/modules/Database/Query/Helpers/excluded";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { mergeAction } from "#voltis/modules/Database/Query/Helpers/mergeAction";
import { resetGlobalDatabaseManager, setGlobalDatabaseManager } from "#voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";

/**
 * The builder's WRITE surface against a real server: what actually
 * lands in a table, and what the server refuses.
 *
 * The upsert arms are the reason this file exists. `excluded()` names
 * the row the server would have inserted, and copying from it is what
 * makes an upsert an upsert — but the copy must not touch the
 * conflict key, and it must leave alone a column the insert never
 * supplied. Both are invisible to a fake: only a real table can show
 * that the untouched column kept its old value.
 *
 * The constraint failures are here for the other half of the
 * contract: a violation comes back with the server's own message and
 * SQLSTATE, its statement's text with placeholders, and no bound
 * value — and the connection survives it. A duplicate key comes back
 * typed, as `UniqueViolationError` naming the violated constraint.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "qb_writes" });

const APPLICATION_NAME = "voltis-live-qb-writes";
const READ_SIDE_APPLICATION_NAME = "voltis-live-qb-writes-read";

/** Bound, so a redacted failure must never render it. */
const BOUND_SENTINEL = "ada.sentinel@example.com";

const teams = table("voltis_live_qb_writes_teams", {
    id: serial().primaryKey(),
    name: text(),
});

const members = table("voltis_live_qb_writes_members", {
    id: serial().primaryKey(),
    email: text(),
    teamId: integer("team_id").nullable(),
    score: integer().default(7),
    note: text().nullable(),
});

async function withConnection<ReturnType>(work: (connection: DatabaseConnection) => Promise<ReturnType>): Promise<ReturnType>
{
    return await withLiveManager(
        harness,
        { applicationName: APPLICATION_NAME, withEncryption: false },
        async (connection) => await work(connection)
    );
}

/** The same connection with a read side of its own, so `pg_stat_activity` can say which side ran a statement. */
async function withSplitConnection<ReturnType>(work: (connection: DatabaseConnection) => Promise<ReturnType>): Promise<ReturnType>
{
    return await withLiveManager(
        harness,
        {
            applicationName: APPLICATION_NAME,
            withEncryption: false,
            connectionOverrides: { read: { applicationName: READ_SIDE_APPLICATION_NAME } },
        },
        async (connection) => await work(connection)
    );
}

async function rowsOf(tableName: string): Promise<readonly Record<string, unknown>[]>
{
    return (await harness.adminExecute(`select * from ${tableName} order by id`)).rows;
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw("set lock_timeout = '3s'");
    await harness.adminExecuteRaw(`
        create table voltis_live_qb_writes_teams (
            id serial primary key,
            name text not null unique
        );
        create table voltis_live_qb_writes_members (
            id serial primary key,
            email text not null unique,
            team_id integer null references voltis_live_qb_writes_teams (id),
            score integer not null default 7,
            note text null
        );
    `);
});

beforeEach(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    // Each case owns the tables outright, so nothing it writes can
    // decide another case's outcome.
    await harness.adminExecuteRaw(`
        truncate voltis_live_qb_writes_members, voltis_live_qb_writes_teams restart identity cascade;
        insert into voltis_live_qb_writes_teams (name) values ('core'), ('platform');
    `);
});

afterAll(async () => {
    if (liveDatabaseTestsEnabled() === true)
    {
        await harness.adminExecuteRaw(`
            drop table if exists voltis_live_qb_writes_members;
            drop table if exists voltis_live_qb_writes_teams;
        `);
    }

    resetGlobalDatabaseManager();
    await harness.stop();
});

describe("query-builder writes against Postgres", () => {
    describe("inserting", () => {
        liveTest("a multi-row insert lands every row, and the server's own defaults fill what was omitted", async () => {
            const affected = await withConnection(
                async (connection) => await connection.insert(members).values([
                    { email: "ada@example.com" },
                    { email: "grace@example.com", score: 30 },
                ]).execute()
            );
            const rows = await rowsOf("voltis_live_qb_writes_members");

            expect(affected).toBe(2);
            expect(rows.map((row) => row["score"])).toEqual([7, 30]);
        });

        liveTest("returning() hands back the rows the server actually wrote, keys and defaults included", async () => {
            const written = await withConnection(
                async (connection) => await connection.insert(members).values({ email: "ada@example.com" }).returning().first()
            );

            expect(written).toEqual({ id: 1, email: "ada@example.com", teamId: null, score: 7, note: null } as never);
        });

        liveTest("an insert-select copies the rows the select found", async () => {
            await harness.adminExecute("insert into voltis_live_qb_writes_members (email, score) values ($1, 5)", ["seed@example.com"]);

            const copied = await withConnection(async (connection) => {
                // The insert is positional by OUTPUT KEY, so the source
                // names its column as the target column it fills.
                const source = connection.from(teams).select(teams.name.as("email"));

                return await connection.insert(members).columns(members.email).from(source).execute();
            });

            expect(copied).toBe(2);
            expect((await rowsOf("voltis_live_qb_writes_members")).map((row) => row["email"]))
                .toEqual(["seed@example.com", "core", "platform"]);
        });
    });

    describe("what the server refuses", () => {
        liveTest("a duplicate key comes back as UniqueViolationError naming the violated constraint, redacted, and the connection survives it", async () => {
            await harness.adminExecute("insert into voltis_live_qb_writes_members (email) values ($1)", [BOUND_SENTINEL]);

            const { rejection, stillUsable } = await withConnection(async (connection) => ({
                rejection: await FailureCapture.rejection(() => connection.insert(members).values({ email: BOUND_SENTINEL }).execute()),
                stillUsable: await connection.from(members).count(),
            }));

            expect(rejection).toBeInstanceOf(UniqueViolationError);

            // Still a QueryExecutionError, so a catch written for the
            // family keeps matching the typed subclass.
            expect(rejection).toBeInstanceOf(QueryExecutionError);

            const violation = rejection as UniqueViolationError;

            expect(violation.code).toBe("database-unique-violation");
            expect(violation.sqlState).toBe("23505");

            // The name comes from the server error's own constraint
            // field — the key the DDL above lets the server name — and
            // the duplicate value stays in DETAIL, inside `cause`.
            expect(violation.constraintName).toBe("voltis_live_qb_writes_members_email_key");
            expect(violation.message).toStartWith(
                "Database unique violation (SQLSTATE 23505): duplicate key value violates unique constraint "
                    + "\"voltis_live_qb_writes_members_email_key\""
            );
            expect(violation.sql).toContain("$1");
            expect(violation.message).not.toContain(BOUND_SENTINEL);
            expect(stillUsable).toBe(1);
        });

        liveTest("a foreign key with no parent comes back as a plain QueryExecutionError 23503 — never the unique-violation subclass — redacted, and the connection survives it", async () => {
            await harness.adminExecute("insert into voltis_live_qb_writes_members (email) values ($1)", [BOUND_SENTINEL]);

            const { rejection, stillUsable } = await withConnection(async (connection) => ({
                rejection: await FailureCapture.rejection(
                    () => connection.insert(members).values({ email: "orphan@example.com", teamId: 9_999 }).execute()
                ),
                stillUsable: await connection.from(members).count(),
            }));

            expect(rejection).toBeInstanceOf(QueryExecutionError);
            expect(rejection).not.toBeInstanceOf(UniqueViolationError);
            expect((rejection as QueryExecutionError).code).toBe("database-query-failed");
            expect((rejection as QueryExecutionError).sqlState).toBe("23503");
            expect((rejection as QueryExecutionError).sql).toContain("$1");
            expect((rejection as Error).message).not.toContain("orphan@example.com");
            expect(stillUsable).toBe(1);
        });

        liveTest("a not-null violation is 23502, and the statement's own text comes back with it", async () => {
            await harness.adminExecute("insert into voltis_live_qb_writes_members (email) values ($1)", ["ada@example.com"]);

            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.update(members).set({ email: null as never }).allowUnrestricted().execute()
                )
            );

            expect(rejection).toBeInstanceOf(QueryExecutionError);
            expect((rejection as QueryExecutionError).sqlState).toBe("23502");
            expect((rejection as QueryExecutionError).sql).toContain("update \"voltis_live_qb_writes_members\"");
        });

        liveTest("a where-less update is refused by the BUILDER, before the server is asked to rewrite the table", async () => {
            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.update(members).set({ score: 0 }).execute()
                )
            );

            expect(rejection).toBeInstanceOf(UnrestrictedWriteError);
        });
    });

    describe("upserts", () => {
        liveTest("doUpdate with excluded() and a where takes the incoming value only when the condition holds", async () => {
            await harness.adminExecute(
                "insert into voltis_live_qb_writes_members (email, score) values ($1, 30)",
                ["ada@example.com"]
            );

            await withConnection(
                async (connection) => await connection.insert(members)
                    .values({ email: "ada@example.com", score: 10 })
                    .onConflict(members.email)
                    .doUpdate({
                        set: { score: excluded(members.score) },
                        // The ordered operators live on the column's
                        // own family surface; `excluded()` is the value
                        // being compared against.
                        where: members.score.lt(excluded(members.score)),
                    })
                    .execute()
            );

            // 10 is not greater than 30, so the row keeps its own score.
            expect((await rowsOf("voltis_live_qb_writes_members"))[0]?.["score"]).toBe(30);
        });

        liveTest("doUpdateFromExcluded() keeps the conflict key and leaves a column the insert never supplied ALONE", async () => {
            await harness.adminExecute(
                "insert into voltis_live_qb_writes_members (email, score, note) values ($1, 30, 'kept')",
                ["ada@example.com"]
            );

            await withConnection(
                async (connection) => await connection.insert(members)
                    .values({ email: "ada@example.com", score: 10 })
                    .onConflict(members.email)
                    .doUpdateFromExcluded()
                    .execute()
            );

            const [row] = await rowsOf("voltis_live_qb_writes_members");

            expect(row?.["score"]).toBe(10);
            expect(row?.["email"]).toBe("ada@example.com");
            expect(row?.["note"]).toBe("kept");
        });

        liveTest("onConflictDoNothing() skips the collision, and the returning terminal has no row to hand back", async () => {
            await harness.adminExecute("insert into voltis_live_qb_writes_members (email) values ($1)", ["ada@example.com"]);

            const skipped = await withConnection(
                async (connection) => await connection.insert(members)
                    .values({ email: "ada@example.com" })
                    .onConflictDoNothing()
                    .returning()
                    .first()
            );

            expect(skipped).toBeNull();
            expect(await rowsOf("voltis_live_qb_writes_members")).toHaveLength(1);
        });

        liveTest("onConflictOnConstraint() names the server's own constraint", async () => {
            await harness.adminExecute("insert into voltis_live_qb_writes_members (email, score) values ($1, 1)", ["ada@example.com"]);

            await withConnection(
                async (connection) => await connection.insert(members)
                    .values({ email: "ada@example.com", score: 99 })
                    .onConflictOnConstraint("voltis_live_qb_writes_members_email_key")
                    .doUpdate({ set: { score: excluded(members.score) } })
                    .execute()
            );

            expect((await rowsOf("voltis_live_qb_writes_members"))[0]?.["score"]).toBe(99);
        });
    });

    describe("updating and deleting", () => {
        liveTest("set() takes an expression, and increment().returning() hands back what the server computed", async () => {
            await harness.adminExecute("insert into voltis_live_qb_writes_members (email, score) values ($1, 5)", ["ada@example.com"]);

            const updated = await withConnection(
                async (connection) => await connection.update(members)
                    .increment(members.score, 3)
                    .where(members.email.eq("ada@example.com"))
                    .returning()
                    .first()
            );

            expect((updated as { score: number }).score).toBe(8);
        });

        liveTest("update … from joins another table to decide the new value", async () => {
            await harness.adminExecute(
                "insert into voltis_live_qb_writes_members (email, team_id) values ($1, 1)",
                ["ada@example.com"]
            );

            await withConnection(
                async (connection) => await connection.update(members)
                    .from(teams)
                    .set({ note: teams.name })
                    .where(members.teamId.eq(teams.id as never))
                    .execute()
            );

            expect((await rowsOf("voltis_live_qb_writes_members"))[0]?.["note"]).toBe("core");
        });

        liveTest("delete … using removes exactly the rows the join matched", async () => {
            await harness.adminExecute(`
                insert into voltis_live_qb_writes_members (email, team_id) values ('ada@example.com', 1), ('grace@example.com', 2);
            `);

            const removed = await withConnection(
                async (connection) => await connection.delete(members)
                    .using(teams)
                    .where(members.teamId.eq(teams.id as never).and(teams.name.eq("core")))
                    .execute()
            );

            expect(removed).toBe(1);
            expect((await rowsOf("voltis_live_qb_writes_members")).map((row) => row["email"])).toEqual(["grace@example.com"]);
        });

        liveTest("allowUnrestricted() is the deliberate spelling for a whole-table write, and reports what it touched", async () => {
            await harness.adminExecute(`
                insert into voltis_live_qb_writes_members (email) values ('ada@example.com'), ('grace@example.com');
            `);

            const affected = await withConnection(
                async (connection) => await connection.update(members).set({ score: 1 }).allowUnrestricted().execute()
            );

            expect(affected).toBe(2);
        });
    });

    describe("merge", () => {
        liveTest("three arms decide per row — matched updates, not matched inserts, not matched by source deletes — and mergeAction() reports each", async () => {
            // The source is the teams table's email-shaped names: ada is
            // in both (UPDATE), grace only in the source (INSERT), stale
            // only in the target (DELETE). The seeded team names carry
            // no @, so the source's where keeps them out.
            await harness.adminExecute("insert into voltis_live_qb_writes_members (email, score) values ('ada@example.com', 1), ('stale@example.com', 2)");
            await harness.adminExecute("insert into voltis_live_qb_writes_teams (name) values ('ada@example.com'), ('grace@example.com')");

            const actions = await withConnection(async (connection) => {
                const incoming = connection.from(teams).select(teams.name.as("email")).where(teams.name.endsWith("@example.com")).as("incoming");

                return await connection.merge(members)
                    .using(incoming, members.email.eq(incoming.email as never))
                    .whenMatched().thenUpdate({ score: 100 })
                    .whenNotMatched().thenInsert({ email: incoming.email as never })
                    .whenNotMatchedBySource().thenDelete()
                    .returning(members.email, mergeAction().as("action"))
                    .get();
            });

            expect(actions.map((row) => `${(row as { email: string }).email}:${(row as { action: string }).action}`).sort()).toEqual([
                "ada@example.com:UPDATE",
                "grace@example.com:INSERT",
                "stale@example.com:DELETE",
            ]);

            const remaining = await rowsOf("voltis_live_qb_writes_members");

            expect(remaining.map((row) => [row["email"], row["score"]])).toEqual([["ada@example.com", 100], ["grace@example.com", 7]]);
        });
    });

    describe("statements that carry a write inside a select", () => {
        liveTest("a data-modifying CTE moves rows, and the outer select reads what moved", async () => {
            await harness.adminExecute(`
                insert into voltis_live_qb_writes_members (email, score) values ('ada@example.com', 1), ('grace@example.com', 2);
            `);

            const moved = await withConnection(async (connection) => {
                const removed = connection.delete(members).where(members.score.lt(2)).returning(members.email).as("removed");

                return await connection.with(removed).from(removed).get();
            });

            expect(moved).toEqual([{ email: "ada@example.com" }] as never);
            expect(await rowsOf("voltis_live_qb_writes_members")).toHaveLength(1);
        });

        liveTest("exists() and notExists() over such a select run its write once, its WITH clause lifted to the top, and answer from what it returned", async () => {
            await harness.adminExecute("insert into voltis_live_qb_writes_members (email, score) values ('ada@example.com', 1), ('grace@example.com', 9)");

            const answers = await withConnection(async (connection) => {
                const removed = connection.delete(members).where(members.score.lt(2)).returning(members.email).as("removed");
                const unmatched = connection.delete(members).where(members.score.lt(0)).returning(members.email).as("unmatched");

                return [await connection.with(removed).from(removed).exists(), await connection.with(unmatched).from(unmatched).notExists()];
            });

            expect(answers).toEqual([true, true]);
            expect((await rowsOf("voltis_live_qb_writes_members")).map((row) => row["email"])).toEqual(["grace@example.com"]);
        });

        liveTest("a count() over the whole of such a select, after distinct(), counts what its write returned", async () => {
            await harness.adminExecute(
                "insert into voltis_live_qb_writes_members (email, score) values ('ada@example.com', 1), ('alan@example.com', 1), ('grace@example.com', 9)"
            );

            const distinctScores = await withConnection(async (connection) => {
                const removed = connection.delete(members).where(members.score.lt(2)).returning(members.score).as("removed");

                return await connection.with(removed).from(removed).distinct().count();
            });

            // Two rows were removed, both scoring 1: one distinct score.
            expect(distinctScores).toBe(1);
            expect(await rowsOf("voltis_live_qb_writes_members")).toHaveLength(1);
        });

        liveTest("such a select run as a subquery is refused by the BUILDER, so the server never sees what it would refuse", async () => {
            await harness.adminExecute("insert into voltis_live_qb_writes_members (email, score) values ('ada@example.com', 1)");

            const refusal = await withConnection(async (connection) => {
                const removed = connection.delete(members).where(members.score.lt(2)).returning(members.email).as("removed");

                return await FailureCapture.rejection(
                    () => connection.from(connection.with(removed).from(removed).as("outer")).get(),
                    QueryBuildError
                );
            });

            expect(refusal.message).toContain("the named query 'outer' cannot carry a WITH clause that writes");
            expect(await rowsOf("voltis_live_qb_writes_members")).toHaveLength(1);
        });

        // A select builder spliced into a template writes its statement
        // whole, and the builder cannot see where the template puts it:
        // these cases pin the server's half of what the docs state.
        liveTest("such a select interpolated as the whole of a tagged template runs its write once, its WITH clause standing at the top", async () => {
            await harness.adminExecute("insert into voltis_live_qb_writes_members (email, score) values ('ada@example.com', 1), ('grace@example.com', 9)");

            const moved = await withConnection(async (connection) => {
                const removed = connection.delete(members).where(members.score.lt(2)).returning(members.email).as("removed");

                return await connection.sql`${connection.with(removed).from(removed)}`;
            });

            expect(moved).toEqual([{ email: "ada@example.com" }] as never);
            expect((await rowsOf("voltis_live_qb_writes_members")).map((row) => row["email"])).toEqual(["grace@example.com"]);
        });

        liveTest("such a select nested inside a tagged template is refused by the SERVER as 0A000, and nothing is written", async () => {
            await harness.adminExecute("insert into voltis_live_qb_writes_members (email, score) values ('ada@example.com', 1)");

            const rejection = await withConnection(async (connection) => {
                const removed = connection.delete(members).where(members.score.lt(2)).returning(members.email).as("removed");

                return await FailureCapture.rejection(
                    async () => await connection.sql`select count(*) as moved from (${connection.with(removed).from(removed)}) as moved_rows`,
                    QueryExecutionError
                );
            });

            expect(rejection.sqlState).toBe("0A000");
            expect(await rowsOf("voltis_live_qb_writes_members")).toHaveLength(1);
        });

        liveTest("the server's refusal of such a nested select aborts the transaction it runs in, rolling back the work before it", async () => {
            const rejection = await withConnection(async (connection) => await FailureCapture.rejection(
                () => connection.transaction(async (transaction) => {
                    await transaction.insert(members).values({ email: "ada@example.com" }).execute();

                    const removed = transaction.delete(members).where(members.score.lt(2)).returning(members.email).as("removed");

                    await FailureCapture.rejection(
                        async () => await transaction.sql`select count(*) as moved from (${transaction.with(removed).from(removed)}) as moved_rows`,
                        QueryExecutionError
                    );
                }),
                TransactionAbortedError
            ));

            expect(rejection.cause).toBeInstanceOf(QueryExecutionError);
            expect((rejection.cause as QueryExecutionError).sqlState).toBe("0A000");
            expect(await rowsOf("voltis_live_qb_writes_members")).toHaveLength(0);
        });

        liveTest("such a select runs on the WRITE side of a split connection — the server says which backend ran it", async () => {
            await harness.adminExecute("insert into voltis_live_qb_writes_members (email, score) values ('ada@example.com', 1)");

            await withSplitConnection(async (connection) => {
                const removed = connection.delete(members).where(members.score.lt(2)).returning(members.email).as("removed");

                await connection.with(removed).from(removed).get();

                const readSideBackends = await backendStates(harness, READ_SIDE_APPLICATION_NAME);

                // The read side was never asked for a connection: a
                // replica cannot perform the write the select carries.
                expect(readSideBackends).toEqual([]);
            });
        });
    });

    describe("truncate and explain", () => {
        liveTest("truncate with restart identity empties the table and resets the sequence", async () => {
            await harness.adminExecute("insert into voltis_live_qb_writes_members (email) values ('ada@example.com')");

            const afterTruncate = await withConnection(async (connection) => {
                await connection.truncate(members, { restartIdentity: true, cascade: true }).execute();
                await connection.insert(members).values({ email: "fresh@example.com" }).execute();

                return await connection.from(members).select(members.id).get();
            });

            expect(afterTruncate).toEqual([{ id: 1 }] as never);
        });

        liveTest("explaining a write PLANS it without performing it", async () => {
            const plan = await withConnection(
                async (connection) => await connection.insert(members).values({ email: "planned@example.com" }).explain()
            );

            expect(plan.plan.nodeType.length).toBeGreaterThan(0);
            expect(await rowsOf("voltis_live_qb_writes_members")).toEqual([]);
        });

        liveTest("analyzeAndWrite DOES perform it — inside a transaction that rolls back, so the table is left alone", async () => {
            await withConnection(async (connection) => {
                const handle = await connection.beginTransaction();

                try
                {
                    const plan = await handle.insert(members).values({ email: "measured@example.com" }).explain({ analyzeAndWrite: true });

                    expect(plan.executionTimeMs).not.toBeNull();
                }
                finally
                {
                    await handle.rollback();
                }
            });

            expect(await rowsOf("voltis_live_qb_writes_members")).toEqual([]);
        });
    });

    describe("the facade and the helper reach the same table", () => {
        liveTest("DB.insert() lands its row like any other write", async () => {
            await withLiveManager(
                harness,
                { applicationName: APPLICATION_NAME, withEncryption: false },
                async (_connection, manager) => {
                    setGlobalDatabaseManager(manager);

                    await DB.insert(members).values({ email: "facade@example.com" }).execute();
                }
            );

            expect((await rowsOf("voltis_live_qb_writes_members")).map((row) => row["email"])).toEqual(["facade@example.com"]);
        });
    });
});
