import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { boolean } from "#voltis/modules/Database/Schema/Helpers/boolean";
import { withLiveManager } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { count } from "#voltis/modules/Database/Query/Helpers/count";
import { boolAnd } from "#voltis/modules/Database/Query/Helpers/boolAnd";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { notExists } from "#voltis/modules/Database/Query/Helpers/notExists";
import { recursive } from "#voltis/modules/Database/Query/Helpers/recursive";
import { rowNumber } from "#voltis/modules/Database/Query/Helpers/rowNumber";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { sql } from "#voltis/modules/Database/Query/Helpers/sql";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { valuesSource } from "#voltis/modules/Database/Schema/Helpers/valuesSource";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";

/**
 * The builder's READ surface against a real server. What the fast
 * tier cannot answer is whether the SQL is right — a projection map
 * agreeing with a scripted row proves the assembler, not the
 * statement — so every case here reads rows Postgres actually
 * produced, through the shapes the builder promises: flat rows,
 * nested join shapes, the null a missing outer-joined source becomes,
 * and the exact keys a table expansion yields.
 *
 * Two of them are about honesty rather than shape. The debug
 * rendering must be EXECUTABLE — a developer pastes it into psql —
 * so a hostile literal has to survive the round trip and return the
 * same rows the parameterised statement did. And a failing statement
 * must come back redacted: the server's own message, the statement's
 * text with its placeholders, a parameter count, and no bound value.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "qb_reads" });

const APPLICATION_NAME = "voltis-live-qb-reads";

/** A value bound, never rendered — what a redacted failure must not carry. */
const BOUND_SENTINEL = "ada.sentinel@example.com";

const teams = table("voltis_live_qb_reads_teams", {
    id: serial().primaryKey(),
    name: text(),
});

const members = table("voltis_live_qb_reads_members", {
    id: serial().primaryKey(),
    email: text(),
    teamId: integer("team_id").nullable(),
    score: integer(),
    active: boolean(),
});

/** A tree for the recursive walk: root → branch → leaf, plus a second branch under the root. */
const nodes = table("voltis_live_qb_reads_nodes", {
    id: serial().primaryKey(),
    parentId: integer("parent_id").nullable(),
    name: text(),
});

async function withConnection<ReturnType>(work: (connection: DatabaseConnection) => Promise<ReturnType>): Promise<ReturnType>
{
    return await withLiveManager(
        harness,
        { applicationName: APPLICATION_NAME, withEncryption: false },
        async (connection) => await work(connection)
    );
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();

    // A leaked cursor or lock must make a later drop fail LOUD rather
    // than hang the suite.
    await harness.adminExecuteRaw("set lock_timeout = '3s'");
    await harness.adminExecuteRaw(`
        create table voltis_live_qb_reads_teams (
            id serial primary key,
            name text not null
        );
        create table voltis_live_qb_reads_members (
            id serial primary key,
            email text not null,
            team_id integer null references voltis_live_qb_reads_teams (id),
            score integer not null,
            active boolean not null
        );
        create table voltis_live_qb_reads_nodes (
            id serial primary key,
            parent_id integer null references voltis_live_qb_reads_nodes (id),
            name text not null
        );
        insert into voltis_live_qb_reads_nodes (parent_id, name) values (null, 'root'), (1, 'branch'), (2, 'leaf'), (1, 'other branch'), (null, 'second root');
        insert into voltis_live_qb_reads_teams (name) values ('core'), ('platform');
        insert into voltis_live_qb_reads_members (email, team_id, score, active) values
            ('ada@example.com', 1, 30, true),
            ('grace@example.com', 1, 20, true),
            ('alan@example.com', 2, 10, false),
            ('unassigned@example.com', null, 5, true);
    `);
});

afterAll(async () => {
    if (liveDatabaseTestsEnabled() === true)
    {
        await harness.adminExecuteRaw(`
            drop table if exists voltis_live_qb_reads_members;
            drop table if exists voltis_live_qb_reads_teams;
            drop table if exists voltis_live_qb_reads_nodes;
        `);
    }

    await harness.stop();
});

describe("query-builder reads against Postgres", () => {
    describe("the shape of a row", () => {
        liveTest("a flat select carries exactly the projection's own keys", async () => {
            const rows = await withConnection(
                async (connection) => await connection
                    .from(members)
                    .select(members.email, members.score)
                    .orderBy(members.score.desc())
                    .get()
            );

            expect(rows[0]).toEqual({ email: "ada@example.com", score: 30 });
            expect(Object.keys(rows[0] as object)).toEqual(["email", "score"]);
        });

        liveTest("an inner join nests each source under its own key", async () => {
            const rows = await withConnection(
                async (connection) => await connection
                    .from(members)
                    .innerJoin(teams, members.teamId.eq(teams.id as never))
                    .select(members.email, teams.name)
                    .orderBy(members.id.asc())
                    .get()
            );

            expect(rows).toHaveLength(3);
            expect(rows[0]).toEqual({ email: "ada@example.com", name: "core" } as never);
        });

        liveTest("a LEFT join's missing side is one null, never a row of nulls", async () => {
            const rows = await withConnection(
                async (connection) => await connection
                    .from(members)
                    .leftJoin(teams, members.teamId.eq(teams.id as never))
                    .orderBy(members.id.asc())
                    .get()
            );

            const unassigned = rows.at(3) as { readonly voltis_live_qb_reads_teams: unknown } | undefined;

            expect(rows).toHaveLength(4);
            expect(unassigned?.voltis_live_qb_reads_teams).toBeNull();
        });

        liveTest("a whole-table expansion beside one column yields exactly the keys it promised", async () => {
            const rows = await withConnection(
                async (connection) => await connection
                    .from(members)
                    .innerJoin(teams, members.teamId.eq(teams.id as never))
                    .select(teams, members.email)
                    .orderBy(members.id.asc())
                    .get()
            );

            expect(Object.keys(rows[0] as object).sort()).toEqual(["email", "id", "name"]);
        });

        liveTest("$except drops exactly the named columns from an expansion", async () => {
            const rows = await withConnection(
                async (connection) => await connection
                    .from(members)
                    .select(members.$except(members.email, members.teamId))
                    .orderBy(members.id.asc())
                    .get()
            );

            expect(Object.keys(rows[0] as object).sort()).toEqual(["active", "id", "score"]);
        });
    });

    describe("interpolated expression precedence", () => {
        liveTest("Regression: both search branches stay inside the tenant filter when interpolated", async () => {
            await withConnection(async (connection) => {
                const people = valuesSource("people", { id: integer(), tenantId: integer(), name: text(), email: text() }, [
                    { id: 1, tenantId: 1, name: "match", email: "first@example.test" },
                    { id: 2, tenantId: 1, name: "second", email: "match" },
                    { id: 3, tenantId: 2, name: "match", email: "private@example.test" },
                    { id: 4, tenantId: 2, name: "private", email: "match" },
                    { id: 5, tenantId: 1, name: "unmatched", email: "unmatched@example.test" },
                ]);
                const search = people.name.eq("match").or(people.email.eq("match"));
                const tenant = people.tenantId.eq(1);
                const query = connection.from(people).orderBy(people.id.asc());

                // Each OR branch matches both tenants; an ungrouped
                // interpolation leaks a different tenant's row in either order.
                expect(await query.where(search).pluck(people.id)).toEqual([1, 2, 3, 4]);
                expect(await query.where(search).where(tenant).pluck(people.id)).toEqual([1, 2]);
                expect(await query.where(sql<boolean>`${search} and ${tenant}`).pluck(people.id)).toEqual([1, 2]);
                expect(await query.where(sql<boolean>`${tenant} and ${search}`).pluck(people.id)).toEqual([1, 2]);

                const predicate = sql<boolean>`${search} and ${tenant}`;

                expect(await query.where(sql<boolean>`${predicate}`).pluck(people.id)).toEqual([1, 2]);

                const taggedRows = await connection.sql<{ id: number }>`select ${people.id} as id from ${people} where ${search} and ${tenant} order by ${people.id}`;

                expect(taggedRows).toEqual([{ id: 1 }, { id: 2 }]);
            });
        });
    });

    describe("NOT EXISTS operand precedence", () => {
        liveTest("Regression: an empty permitted-value list admits no rows, including rows with a matching denial", async () => {
            await withConnection(async (connection) => {
                const resources = valuesSource("resources", { id: integer() }, [{ id: 1 }, { id: 2 }]);
                const denials = valuesSource("denials", { resourceId: integer() }, [{ resourceId: 2 }]);
                const absent = notExists(connection.from(denials).where(denials.resourceId.eq(resources.id)));
                const query = connection.from(resources).orderBy(resources.id.asc());

                expect(await query.where(absent).pluck(resources.id)).toEqual([1]);

                // Both truth values occur in the correlated subquery.
                // Empty and complete sets catch NOT escaping outside ANY/ALL;
                // singleton sets ensure the predicate still filters by value.
                const cases = [
                    { values: [], included: [], excluded: [1, 2] },
                    { values: [true], included: [1], excluded: [2] },
                    { values: [false], included: [2], excluded: [1] },
                    { values: [true, false], included: [1, 2], excluded: [] },
                ] as const;

                for (const { values, included, excluded } of cases)
                {
                    expect(await query.where(absent.in(values)).pluck(resources.id)).toEqual(included);
                    expect(await query.where(absent.notIn(values)).pluck(resources.id)).toEqual(excluded);
                }
            });
        });
    });

    describe("the debug rendering is executable, and answers the same rows", () => {
        liveTest("a hostile literal survives the round trip through raw SQL", async () => {
            // The rendering exists so a developer can paste it into a
            // client; a quote it failed to escape would either fail to
            // parse or, worse, parse into a different query.
            const hostileEmail = "O'Brien -- not a comment";

            await harness.adminExecute(
                "insert into voltis_live_qb_reads_members (email, team_id, score, active) values ($1, null, 1, true)",
                [hostileEmail]
            );

            try
            {
                const { parameterised, rendered } = await withConnection(async (connection) => {
                    const query = connection.from(members).select(members.email).where(members.email.eq(hostileEmail));

                    return {
                        parameterised: await query.get(),
                        rendered: await connection.select<{ email: string }>(query.toDebugSql()),
                    };
                });

                expect(parameterised).toEqual([{ email: hostileEmail }]);

                // The raw verb hands back the driver's own row, keyed
                // by the projection's alias rather than the output key
                // — what matters is that the rendered SQL parsed and
                // matched the same one row.
                expect(rendered).toHaveLength(1);
                expect(Object.values(rendered[0] as object)).toEqual([hostileEmail]);
            }
            finally
            {
                await harness.adminExecute("delete from voltis_live_qb_reads_members where score = 1", []);
            }
        });
    });

    describe("aggregates, as the server types them", () => {
        liveTest("count() answers a number, not the server's own int8 text", async () => {
            const total = await withConnection(async (connection) => await connection.from(members).count());

            expect(total).toBe(4);
        });

        liveTest("count() over a query that must be WRAPPED still counts the outer rows", async () => {
            // A limit changes what counting means, so the count runs
            // over the limited set rather than beside it.
            const limited = await withConnection(
                async (connection) => await connection.from(members).orderBy(members.id.asc()).limit(2).count()
            );

            expect(limited).toBe(2);
        });

        liveTest("an aggregate over ZERO rows reads null rather than a manufactured value", async () => {
            const row = await withConnection(
                async (connection) => await connection
                    .from(members)
                    .where(members.score.gt(1_000))
                    .select(boolAnd(members.active.eq(true)).as("everyoneActive"), count().as("matched"))
                    .first()
            );

            expect(row).toEqual({ everyoneActive: null, matched: 0 } as never);
        });
    });

    describe("composition the server has to agree with", () => {
        liveTest("a named query stands as a CTE and is selected from by its own keys", async () => {
            const rows = await withConnection(async (connection) => {
                const busy = connection.from(members).select(members.email, members.score).where(members.score.gte(20)).as("busy");

                return await connection.with(busy).from(busy).orderBy(busy.score.desc()).get();
            });

            expect(rows).toEqual([
                { email: "ada@example.com", score: 30 },
                { email: "grace@example.com", score: 20 },
            ] as never);
        });

        liveTest("a recursive member walks a tree from its root — the self reference inside the union is the name the server resolves", async () => {
            const names = await withConnection(async (connection) => {
                const tree = recursive(
                    "tree",
                    connection.from(nodes).select(nodes.id, nodes.parentId, nodes.name).where(nodes.id.eq(1)),
                    (self) => connection.from(nodes).innerJoin(self, nodes.parentId.eq(self.id as never)).select(nodes.id, nodes.parentId, nodes.name)
                );
                const rows = await connection.with(tree).from(tree).orderBy(tree.id.asc()).get();

                return rows.map((row) => row.name);
            });

            // The second root and everything under it never enter the walk.
            expect(names).toEqual(["root", "branch", "leaf", "other branch"]);
        });

        liveTest("a window function numbers the rows the server ordered", async () => {
            const rows = await withConnection(
                async (connection) => await connection
                    .from(members)
                    .select(members.email, rowNumber().over({ orderBy: [members.score.desc()] }).as("position"))
                    .orderBy(members.score.desc())
                    .get()
            );

            expect(rows.map((row) => (row as { position: number }).position)).toEqual([1, 2, 3, 4]);
        });

        liveTest("a set operation answers the union of its sides", async () => {
            const rows = await withConnection(async (connection) => {
                const highScorers = connection.from(members).select(members.email).where(members.score.gte(30));
                const inactive = connection.from(members).select(members.email).where(members.active.eq(false));

                return await highScorers.union(inactive).get();
            });

            expect(rows.map((row) => (row as { email: string }).email).sort())
                .toEqual(["ada@example.com", "alan@example.com"]);
        });

        liveTest("distinctOn keeps one row per key, in the order the server was given", async () => {
            const rows = await withConnection(
                async (connection) => await connection
                    .from(members)
                    .distinctOn(members.teamId)
                    .select(members.teamId, members.email)
                    .orderBy(members.teamId.asc(), members.score.desc())
                    .get()
            );

            expect(rows).toHaveLength(3);
        });
    });

    describe("empty lists and null-bearing comparisons", () => {
        liveTest("in([]) matches nothing and notIn([]) matches everything — the server agrees with the emitted form", async () => {
            const { insideEmpty, outsideEmpty } = await withConnection(async (connection) => ({
                insideEmpty: await connection.from(members).where(members.email.in([])).count(),
                outsideEmpty: await connection.from(members).where(members.email.notIn([])).count(),
            }));

            expect(insideEmpty).toBe(0);
            expect(outsideEmpty).toBe(4);
        });

        liveTest("a NULL inside a `<> all` list yields nothing — three-valued logic, proven on the wire", async () => {
            // The raw form, because the builder refuses a null
            // comparand outright: what is pinned here is the server
            // behaviour that refusal exists to spare the caller.
            const rows = await withConnection(
                async (connection) => await connection.select(
                    "select email from voltis_live_qb_reads_members where email <> all (array['ada@example.com', null])"
                )
            );

            expect(rows).toEqual([]);
        });
    });

    describe("terminals and their failures", () => {
        liveTest("value() over a SQL NULL answers null — absence and a null cell are different answers", async () => {
            const teamId = await withConnection(
                async (connection) => await connection
                    .from(members)
                    .where(members.email.eq("unassigned@example.com"))
                    .value(members.teamId)
            );

            expect(teamId).toBeNull();
        });

        liveTest("a statement the server refuses comes back REDACTED — its text with placeholders, a count, and no value", async () => {
            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.select(
                        "select * from voltis_live_qb_reads_absent_table where email = $1",
                        [BOUND_SENTINEL]
                    )
                )
            );

            expect(rejection).toBeInstanceOf(QueryExecutionError);
            expect((rejection as QueryExecutionError).sqlState).toBe("42P01");
            expect((rejection as QueryExecutionError).sql).toContain("$1");
            expect((rejection as QueryExecutionError).parameterCount).toBe(1);
            expect((rejection as Error).message).not.toContain(BOUND_SENTINEL);
        });
    });

    describe("explain", () => {
        liveTest("a plain explain plans the statement without running it, and names the node the server chose", async () => {
            const plan = await withConnection(async (connection) => await connection.from(members).explain());

            expect(plan.plan.nodeType.length).toBeGreaterThan(0);
            expect(plan.executionTimeMs).toBeNull();
        });

        liveTest("analyze runs it and reports the timings only the server can know", async () => {
            const plan = await withConnection(
                async (connection) => await connection.from(members).explain({ analyze: true, buffers: true, verbose: true })
            );

            expect(plan.executionTimeMs).not.toBeNull();
            expect(plan.planningTimeMs).not.toBeNull();
        });

        liveTest("explaining a LOCKING select takes no lock — the plan is not the statement", async () => {
            const lockCountDuringExplain = await withConnection(async (connection) => {
                await connection.from(members).lockForUpdate().explain();

                const locks = await harness.adminExecute(
                    "select count(*)::int as held from pg_locks l join pg_stat_activity a on a.pid = l.pid " +
                    "where a.application_name = $1 and l.mode = 'RowExclusiveLock'",
                    [APPLICATION_NAME]
                );

                return Number(locks.rows[0]?.["held"]);
            });

            expect(lockCountDuringExplain).toBe(0);
        });
    });
});
