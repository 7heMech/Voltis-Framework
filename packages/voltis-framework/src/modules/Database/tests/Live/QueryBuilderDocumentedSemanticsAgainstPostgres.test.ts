import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { avg } from "@voltis/modules/Database/Query/Helpers/avg";
import { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
import { count } from "@voltis/modules/Database/Query/Helpers/count";
import { denseRank } from "@voltis/modules/Database/Query/Helpers/denseRank";
import { doublePrecision } from "@voltis/modules/Database/Schema/Helpers/doublePrecision";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { ntile } from "@voltis/modules/Database/Query/Helpers/ntile";
import { numeric } from "@voltis/modules/Database/Schema/Helpers/numeric";
import { rank } from "@voltis/modules/Database/Query/Helpers/rank";
import { real } from "@voltis/modules/Database/Schema/Helpers/real";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { smallint } from "@voltis/modules/Database/Schema/Helpers/smallint";
import { sum } from "@voltis/modules/Database/Query/Helpers/sum";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { withLiveManager } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";

/**
 * The PostgreSQL behaviours the query-builder READ pages state as the
 * server's own rules — `json.md`, `expressions.md`, `reading.md` and
 * `aggregates-and-windows.md` — each pinned against a real server so a
 * page can never drift from what Postgres does. None of these is a
 * framework rule: the builder emits the statement, and the server
 * decides what `||` merges, where `NULL` sorts, what `sum()` is typed
 * as, whether a digit is a key or an index. Every case names the page
 * that makes the claim, reads through the builder where the page's
 * example does, and drops to raw SQL only where the claim is about a
 * shape the builder deliberately does not offer.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "qb_doc_semantics" });

const APPLICATION_NAME = "voltis-live-qb-documented-semantics";

type Document = { readonly a: { readonly b?: number; readonly c?: number }; readonly items: readonly string[] };

const scores = table("voltis_live_qb_docs_scores", {
    id: serial().primaryKey(),
    label: text(),
    score: integer().nullable(),
    other: integer().nullable(),
    small: smallint(),
    big: bigint(),
    exact: numeric(),
    ratio: real(),
    weight: doublePrecision(),
    doc: jsonb<Document>(),
    list: jsonb<readonly string[]>(),
});

async function withConnection<ReturnType>(work: (connection: DatabaseConnection) => Promise<ReturnType>): Promise<ReturnType>
{
    return await withLiveManager(
        harness,
        { applicationName: APPLICATION_NAME, withEncryption: false },
        async (connection) => await work(connection)
    );
}

function idsOf(rows: readonly unknown[]): readonly number[]
{
    return rows.map((row) => (row as { readonly id: number }).id);
}

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw("set lock_timeout = '3s'");
    await harness.adminExecuteRaw(`
        create table voltis_live_qb_docs_scores (
            id serial primary key,
            label text not null,
            score integer null,
            other integer null,
            small smallint not null,
            big bigint not null,
            exact numeric not null,
            ratio real not null,
            weight double precision not null,
            doc jsonb not null,
            list jsonb not null
        );
        insert into voltis_live_qb_docs_scores (label, score, other, small, big, exact, ratio, weight, doc, list) values
            ('a', 10,   10,   1, 1, 1.50, 1.5, 1.5, '{"a": {"b": 1}, "items": ["x", "y"]}', '["x", "y"]'),
            ('b', 10,   null, 2, 2, 2.50, 2.5, 2.5, '{"a": {"b": 2}, "items": []}',         '[]'),
            ('c', 5,    null, 3, 3, 3.50, 3.5, 3.5, '{"a": {"b": 3}, "items": []}',         '[]'),
            ('d', null, null, 4, 4, 4.50, 4.5, 4.5, '{"a": {"b": 4}, "items": []}',         '[]');
    `);
});

afterAll(async () => {
    if (liveDatabaseTestsEnabled() === true)
    {
        await harness.adminExecuteRaw("drop table if exists voltis_live_qb_docs_scores");
    }

    await harness.stop();
});

describe("documented PostgreSQL read semantics against Postgres", () => {
    describe("json.md — documents", () => {
        liveTest("merge() is the server's `||`, which merges the TOP level only — a nested object is replaced, not merged", async () => {
            const merged = await withConnection(async (connection) => {
                const merging = connection.from(scores)
                    .select(scores.doc.merge({ a: { c: 1 } }).as("doc"))
                    .where(scores.id.eq(1));

                return await merging.first();
            });

            // `{"a": {"b": 1}} || {"a": {"c": 1}}` keeps the right-hand
            // `a` whole: `b` is gone, not sitting beside `c`.
            expect((merged as { readonly doc: Document }).doc.a).toEqual({ c: 1 });
        });

        liveTest("a one-key path over an array-shaped document is a FIELD read (`->` with text) and finds nothing, where a two-key path (`#>`) reads its digit as an index", async () => {
            const { asField, asIndex } = await withConnection(async (connection) => ({
                asField: await connection.from(scores).select(scores.list.path("0").as("first")).where(scores.id.eq(1)).first(),
                asIndex: await connection.from(scores).select(scores.doc.path("items", "0").as("first")).where(scores.id.eq(1)).first(),
            }));

            expect((asField as { readonly first: unknown }).first).toBeNull();
            expect((asIndex as { readonly first: unknown }).first).toBe("x");
        });
    });

    describe("expressions.md — null semantics and ordering", () => {
        liveTest("isDistinctFrom(value) KEEPS the NULL rows that ne(value) drops", async () => {
            const { distinct, notEqual } = await withConnection(async (connection) => ({
                distinct: await connection.from(scores).select(scores.id).where(scores.score.isDistinctFrom(10)).orderBy(scores.id.asc()).get(),
                notEqual: await connection.from(scores).select(scores.id).where(scores.score.ne(10)).orderBy(scores.id.asc()).get(),
            }));

            expect(idsOf(distinct)).toEqual([3, 4]);
            expect(idsOf(notEqual)).toEqual([3]);
        });

        liveTest("isNotDistinctFrom() between two nullable columns treats two NULLs as EQUAL, where eq() never does", async () => {
            const { nullSafe, plain } = await withConnection(async (connection) => ({
                nullSafe: await connection.from(scores).select(scores.id).where(scores.score.isNotDistinctFrom(scores.other)).orderBy(scores.id.asc()).get(),
                plain: await connection.from(scores).select(scores.id).where(scores.score.eq(scores.other)).orderBy(scores.id.asc()).get(),
            }));

            // Row 1 is 10 = 10; row 4 is NULL beside NULL, which only
            // the null-safe form counts as a match.
            expect(idsOf(nullSafe)).toEqual([1, 4]);
            expect(idsOf(plain)).toEqual([1]);
        });

        liveTest("without a placement, the server sorts NULL AFTER every value ascending and BEFORE every value descending", async () => {
            const { ascending, descending } = await withConnection(async (connection) => ({
                ascending: await connection.from(scores).select(scores.id).orderBy(scores.score.asc(), scores.id.asc()).get(),
                descending: await connection.from(scores).select(scores.id).orderBy(scores.score.desc(), scores.id.asc()).get(),
            }));

            expect(idsOf(ascending)).toEqual([3, 1, 2, 4]);
            expect(idsOf(descending)).toEqual([4, 1, 2, 3]);
        });
    });

    describe("aggregates-and-windows.md — what the server computes and how it types it", () => {
        liveTest("rank() leaves a gap after a tie where denseRank() does not", async () => {
            const rows = await withConnection(
                async (connection) => await connection.from(scores)
                    .select(
                        scores.id,
                        rank().over({ orderBy: [scores.score.desc().nullsLast()] }).as("rank"),
                        denseRank().over({ orderBy: [scores.score.desc().nullsLast()] }).as("dense"),
                    )
                    .orderBy(scores.id.asc())
                    .get()
            );

            expect(rows.map((row) => (row as { readonly rank: number }).rank)).toEqual([1, 1, 3, 4]);
            expect(rows.map((row) => (row as { readonly dense: number }).dense)).toEqual([1, 1, 2, 3]);
        });

        liveTest("sum(...).distinct() adds each distinct value once", async () => {
            const { distinct, plain } = await withConnection(async (connection) => ({
                distinct: await connection.from(scores).value(sum(scores.score).distinct()),
                plain: await connection.from(scores).value(sum(scores.score)),
            }));

            expect(distinct).toBe("15");
            expect(plain).toBe("25");
        });

        liveTest("avg() over an integer column is numeric, carrying the server's full sixteen-digit scale as text", async () => {
            const average = await withConnection(async (connection) => await connection.from(scores).value(avg(scores.score)));

            expect(average).toBe("8.3333333333333333");
        });

        liveTest("sum() is typed by the column: int2 and int4 sum to int8, int8 and numeric to numeric, and the floats keep their own type", async () => {
            const [typed] = await withConnection(
                async (connection) => await connection.select<{
                    readonly small: string; readonly score: string; readonly big: string;
                    readonly exact: string; readonly ratio: string; readonly weight: string;
                }>(
                    "select pg_typeof(sum(small))::text as small, pg_typeof(sum(score))::text as score, pg_typeof(sum(big))::text as big, " +
                    "pg_typeof(sum(exact))::text as exact, pg_typeof(sum(ratio))::text as ratio, pg_typeof(sum(weight))::text as weight " +
                    "from voltis_live_qb_docs_scores"
                )
            );

            expect(typed).toEqual({ small: "bigint", score: "bigint", big: "numeric", exact: "numeric", ratio: "real", weight: "double precision" });

            // And what that means for a caller: the integer and numeric
            // sums arrive as strings, the float sums as numbers.
            const { smallSum, bigSum, ratioSum, weightSum } = await withConnection(async (connection) => ({
                smallSum: await connection.from(scores).value(sum(scores.small)),
                bigSum: await connection.from(scores).value(sum(scores.big)),
                ratioSum: await connection.from(scores).value(sum(scores.ratio)),
                weightSum: await connection.from(scores).value(sum(scores.weight)),
            }));

            expect(smallSum).toBe("10");
            expect(bigSum).toBe("10");
            expect(ratioSum).toBe(12);
            expect(weightSum).toBe(12);
        });

        liveTest("ntile() is an integer, arriving as a number directly, where the other ranking functions are int8 text decoded under the safe-integer guard", async () => {
            const [typed] = await withConnection(
                async (connection) => await connection.select<{ readonly ntile: string; readonly rank: string }>(
                    "select pg_typeof(ntile(2) over (order by id))::text as ntile, pg_typeof(rank() over (order by id))::text as rank " +
                    "from voltis_live_qb_docs_scores limit 1"
                )
            );

            expect(typed).toEqual({ ntile: "integer", rank: "bigint" });

            const buckets = await withConnection(
                async (connection) => await connection.from(scores)
                    .select(scores.id, ntile(2).over({ orderBy: [scores.id.asc()] }).as("bucket"))
                    .orderBy(scores.id.asc())
                    .get()
            );

            expect(buckets.map((row) => (row as { readonly bucket: number }).bucket)).toEqual([1, 1, 2, 2]);
        });

        liveTest("a bare count() windowed runs as the star form — the server refuses `count() over ()` itself, which is why the grammar emits `count(*)`", async () => {
            const totals = await withConnection(
                async (connection) => await connection.from(scores).select(scores.id, count().over({}).as("total")).orderBy(scores.id.asc()).get()
            );

            expect(totals.map((row) => (row as { readonly total: number }).total)).toEqual([4, 4, 4, 4]);

            const refusal = await withConnection(async (connection) => {
                try
                {
                    await connection.select("select count() over () from voltis_live_qb_docs_scores");
                }
                catch (thrown)
                {
                    return thrown as { readonly sqlState?: string };
                }

                throw new Error("expected the server to refuse count() over ()");
            });

            expect(refusal.sqlState).toBe("42809");
        });
    });

    describe("reading.md — terminals and distinct on", () => {
        liveTest("exists() over no rows is false and notExists() true — the server's answer, not a manufactured one", async () => {
            const { exists, notExists } = await withConnection(async (connection) => ({
                exists: await connection.from(scores).where(scores.id.eq(999)).exists(),
                notExists: await connection.from(scores).where(scores.id.eq(999)).notExists(),
            }));

            expect(exists).toBe(false);
            expect(notExists).toBe(true);
        });

        liveTest("distinctOn() with no ordering is accepted and answers one row per key — which row survives is the server's arbitrary choice", async () => {
            const rows = await withConnection(
                async (connection) => await connection.from(scores).distinctOn(scores.score).select(scores.score, scores.id).get()
            );

            const surviving = rows.map((row) => (row as { readonly score: number | null }).score).sort((left, right) => (left ?? -1) - (right ?? -1));

            expect(rows).toHaveLength(3);
            expect(surviving).toEqual([null, 5, 10]);
        });
    });
});
