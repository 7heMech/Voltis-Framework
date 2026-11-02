import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { bigint } from "@voltis/modules/Database/Schema/Helpers/bigint";
import { withLiveManager } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { cast } from "@voltis/modules/Database/Query/Helpers/cast";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { enumType } from "@voltis/modules/Database/Schema/Helpers/enumType";
import { json } from "@voltis/modules/Database/Schema/Helpers/json";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { tsvector } from "@voltis/modules/Database/Schema/Helpers/tsvector";
import { vector } from "@voltis/modules/Database/Schema/Helpers/vector";
import { webSearchTsQuery } from "@voltis/modules/Database/Query/Helpers/webSearchTsQuery";
import { tsQuery } from "@voltis/modules/Database/Query/Helpers/tsQuery";
import type { DatabaseConnection } from "@voltis/modules/Database/DatabaseConnection";

/**
 * The typed column families against a real server. Each family exists
 * because the SERVER treats its values differently from text, and the
 * builder's job is to emit the operators and casts that keep that
 * treatment — which only Postgres can confirm.
 *
 * The sharpest of them is the JSON pair. A `jsonb` leaf compared as a
 * NUMBER is compared numerically, while the same leaf read as text
 * compares as text — so `age > 9` is true for 41 through one and
 * false through the other. And a `json` column is deliberately given
 * a narrower surface than `jsonb`, because Postgres offers it no
 * equality operator at all: the refusals in the type layer exist so a
 * caller meets a compile error instead of a 42883 on the wire, which
 * is pinned here.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "qb_typed_families" });

const APPLICATION_NAME = "voltis-live-qb-families";

const planType = enumType("voltis_live_qb_plan", ["free", "pro"]);

// Declared in an order the alphabet would reverse, so an ordering test can tell declaration order from text order.
const tierType = enumType("voltis_live_qb_tier", ["pro", "free"]);

const tiers = table("voltis_live_qb_tiers", {
    id: serial().primaryKey(),
    tier: tierType,
});

const documents = table("voltis_live_qb_families", {
    id: serial().primaryKey(),
    plan: planType.default("free"),
    meta: jsonb<{ age: number; label: string }>(),
    doc: json<{ note: string; items: string[] }>().nullable(),
    tags: text().array(),
    numbers: bigint().array(),
    embedding: vector(3).nullable(),
    search: tsvector().configuration("english").nullable(),
    body: text(),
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
    await harness.adminExecuteRaw("set lock_timeout = '3s'");

    // The extension is dropped with the schema on every reset, so it
    // is created here rather than assumed.
    await harness.adminExecuteRaw("create extension if not exists vector schema public");
    await harness.adminExecuteRaw(`
        create type voltis_live_qb_plan as enum ('free', 'pro');
        create type voltis_live_qb_tier as enum ('pro', 'free');
        create table voltis_live_qb_tiers (
            id serial primary key,
            tier voltis_live_qb_tier not null
        );
        insert into voltis_live_qb_tiers (tier) values ('free'), ('pro'), ('free');
        create table voltis_live_qb_families (
            id serial primary key,
            plan voltis_live_qb_plan not null default 'free',
            meta jsonb not null,
            doc json null,
            tags text[] not null,
            numbers int8[] not null,
            embedding vector(3) null,
            search tsvector null,
            body text not null
        );
        insert into voltis_live_qb_families (plan, meta, doc, tags, numbers, embedding, search, body) values
            (
                'pro',
                '{"age": 41, "label": "senior", "__proto__": {"polluted": true}}',
                '{"note": "a json note", "items": ["a", "b", "c"]}',
                array['alpha', 'beta'],
                array[9007199254740993, -1]::int8[],
                '[1,0,0]',
                to_tsvector('english', 'the runners were running quickly'),
                'the runners were running quickly'
            ),
            (
                'free',
                '{"age": 9, "label": "junior"}',
                null,
                array['gamma', '🙂 tag'],
                array[1, 2]::int8[],
                '[0,1,0]',
                to_tsvector('english', 'a quiet document'),
                'a quiet document'
            );
    `);
});

afterAll(async () => {
    if (liveDatabaseTestsEnabled() === true)
    {
        await harness.adminExecuteRaw(`
            drop table if exists voltis_live_qb_families;
            drop table if exists voltis_live_qb_tiers;
            drop type if exists voltis_live_qb_plan;
            drop type if exists voltis_live_qb_tier;
        `);
    }

    await harness.stop();
});

describe("typed column families against Postgres", () => {
    describe("jsonb", () => {
        liveTest("a leaf compared as a NUMBER is compared numerically, where the same leaf as TEXT is not", async () => {
            const { throughTheBuilder, throughRawText } = await withConnection(async (connection) => ({
                throughTheBuilder: await connection.from(documents).where(documents.meta.field("age").gt(9)).count(),
                throughRawText: await connection.select(
                    "select id from voltis_live_qb_families where meta->>'age' > '9'"
                ),
            }));

            // 41 > 9 as numbers; "41" > "9" is false as text. The cast
            // the builder emits is the whole difference.
            expect(throughTheBuilder).toBe(1);
            expect(throughRawText).toEqual([]);
        });

        liveTest("contains() and hasKey() find the document the server holds", async () => {
            const { contained, keyed } = await withConnection(async (connection) => ({
                contained: await connection.from(documents).where(documents.meta.contains({ label: "senior" })).count(),
                keyed: await connection.from(documents).where(documents.meta.hasKey("label")).count(),
            }));

            expect(contained).toBe(1);
            expect(keyed).toBe(2);
        });

        liveTest("the document is stored as an OBJECT, encoded exactly once", async () => {
            // A document encoded twice would arrive as a jsonb STRING
            // holding JSON text, and every operator over it would miss.
            const kinds = await withConnection(
                async (connection) => await connection.select<{ kind: string }>(
                    "select jsonb_typeof(meta) as kind from voltis_live_qb_families"
                )
            );

            expect(kinds.map((row) => row.kind)).toEqual(["object", "object"]);
        });

        liveTest("the rewrites the server executes: setField() replaces one key in place, append() extends the array — read back as the builder typed them", async () => {
            const readBack = await withConnection(async (connection) => {
                const [inserted] = await connection.insert(documents)
                    .values({ plan: "free", meta: { age: 1, label: "temporary" }, tags: ["x"], numbers: [], body: "temporary" })
                    .returning(documents.id)
                    .get();
                const identifier = (inserted as { id: number }).id;

                try
                {
                    await connection.update(documents)
                        .set({ meta: documents.meta.setField("age", 2), tags: documents.tags.append("y") })
                        .where(documents.id.eq(identifier))
                        .execute();

                    return await connection.from(documents).select(documents.meta, documents.tags).where(documents.id.eq(identifier)).first();
                }
                finally
                {
                    await connection.delete(documents).where(documents.id.eq(identifier)).execute();
                }
            });

            expect(readBack).toEqual({ meta: { age: 2, label: "temporary" }, tags: ["x", "y"] } as never);
        });

        liveTest("a planted prototype key is stripped on the way in, while the server keeps holding it", async () => {
            const { readBack, storedKeys } = await withConnection(async (connection) => ({
                readBack: await connection.from(documents).where(documents.plan.eq("pro")).value(documents.meta),
                storedKeys: await connection.select<{ key: string }>(
                    "select jsonb_object_keys(meta) as key from voltis_live_qb_families where plan = 'pro'"
                ),
            }));

            expect(storedKeys.map((row) => row.key)).toContain("__proto__");
            expect(Object.prototype.hasOwnProperty.call(readBack as object, "__proto__")).toBe(false);
            expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
        });
    });

    describe("json — the narrowed surface", () => {
        liveTest("a leaf descends through a jsonb cast, so the comparison the server refuses on json never happens", async () => {
            const matched = await withConnection(
                async (connection) => await connection.from(documents).where(documents.doc.field("note").eq("a json note")).count()
            );

            expect(matched).toBe(1);
        });

        liveTest("toJsonb() reopens the full surface — the documented way to reach a jsonb operator from a json column", async () => {
            const matched = await withConnection(
                async (connection) => await connection
                    .from(documents)
                    .where(documents.doc.toJsonb().contains({ note: "a json note" }))
                    .count()
            );

            expect(matched).toBe(1);
        });

        liveTest("a nested array is measured by casting the descended leaf back to a document", async () => {
            // A descended leaf is a VALUE, not a document, so the
            // document operators are not on it; the cast is the
            // supported way back to them, and it emits the server's
            // own jsonb_array_length over the descent.
            const length = await withConnection(
                async (connection) => await connection
                    .from(documents)
                    .where(documents.plan.eq("pro"))
                    .value(cast(documents.doc.field("items"), jsonb()).arrayLength())
            );

            expect(length).toBe(3);
        });

        liveTest("the server has NO equality operator for json — which is why the column's own surface refuses it", async () => {
            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.select("select id from voltis_live_qb_families where doc = doc")
                )
            );

            expect(rejection).toBeInstanceOf(QueryExecutionError);
            expect((rejection as QueryExecutionError).sqlState).toBe("42883");
        });
    });

    describe("enum", () => {
        liveTest("eq() and in() match the server's own labels", async () => {
            const { exact, either } = await withConnection(async (connection) => ({
                exact: await connection.from(documents).where(documents.plan.eq("pro")).count(),
                either: await connection.from(documents).where(documents.plan.in(["free", "pro"])).count(),
            }));

            expect(exact).toBe(1);
            expect(either).toBe(2);
        });

        liveTest("ordering follows the type's DECLARATION order, not the alphabet", async () => {
            // The tier type declares 'pro' before 'free' — the reverse of
            // their text order — so the two orders give different answers
            // here, where the plan type ('free', 'pro') could not tell them apart.
            const { declared, asText } = await withConnection(async (connection) => ({
                declared: await connection.from(tiers).select(tiers.tier).orderBy(tiers.tier.asc()).get(),
                asText: await connection.select<{ tier: string }>("select tier::text as tier from voltis_live_qb_tiers order by tier::text asc"),
            }));

            expect(declared.map((row) => (row as { tier: string }).tier)).toEqual(["pro", "free", "free"]);
            expect(asText.map((row) => row.tier)).toEqual(["free", "free", "pro"]);
        });

        liveTest("a label the type does not declare is refused by the SERVER as invalid input", async () => {
            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.select("select id from voltis_live_qb_families where plan = $1", ["enterprise"])
                )
            );

            expect(rejection).toBeInstanceOf(QueryExecutionError);
            expect((rejection as QueryExecutionError).sqlState).toBe("22P02");
        });
    });

    describe("arrays", () => {
        liveTest("contains and overlaps answer over the real array type", async () => {
            const { contains, overlaps } = await withConnection(async (connection) => ({
                contains: await connection.from(documents).where(documents.tags.contains(["alpha"])).count(),
                overlaps: await connection.from(documents).where(documents.tags.overlaps(["gamma", "absent"])).count(),
            }));

            expect(contains).toBe(1);
            expect(overlaps).toBe(1);
        });

        liveTest("every array contains the EMPTY array — the server's own rule, not the builder's", async () => {
            const matched = await withConnection(
                async (connection) => await connection.from(documents).where(documents.tags.contains([])).count()
            );

            expect(matched).toBe(2);
        });

        liveTest("an int8 array round-trips as exact text — a value past 2^53 survives", async () => {
            const numbers = await withConnection(
                async (connection) => await connection
                    .from(documents)
                    .where(documents.plan.eq("pro"))
                    .value(documents.numbers)
            );

            expect(numbers).toEqual(["9007199254740993", "-1"]);
        });

        liveTest("an astral character in an element survives the round trip", async () => {
            const tags = await withConnection(
                async (connection) => await connection
                    .from(documents)
                    .where(documents.plan.eq("free"))
                    .value(documents.tags)
            );

            expect(tags).toEqual(["gamma", "🙂 tag"]);
        });
    });

    describe("full text", () => {
        liveTest("matches() searches under the column's DECLARED configuration, which stems the query the same way the index did", async () => {
            // The document was indexed with `english`, which stems
            // "running" to "run"; searching for "run" finds it only if
            // the query is parsed under the same configuration.
            const matched = await withConnection(
                async (connection) => await connection.from(documents).where(documents.search.matches("run")).count()
            );

            expect(matched).toBe(1);
        });

        liveTest("the web-search parser takes hostile input in its stride", async () => {
            const matched = await withConnection(
                async (connection) => await connection
                    .from(documents)
                    .where(documents.search.matches(webSearchTsQuery("english", "the & | ! <-> \\ ((( runners")))
                    .count()
            );

            expect(matched).toBe(1);
        });

        liveTest("the STRICT parser refuses the same garbage — the server's own syntax error", async () => {
            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.from(documents).where(documents.search.matches(tsQuery("english", "& | !"))).count()
                )
            );

            expect(rejection).toBeInstanceOf(QueryExecutionError);
            expect((rejection as QueryExecutionError).sqlState).toBe("42601");
        });

        liveTest("a configuration the server does not know is refused by name", async () => {
            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.from(documents).where(documents.search.matches(webSearchTsQuery("klingon", "run"))).count()
                )
            );

            expect(rejection).toBeInstanceOf(QueryExecutionError);
            expect((rejection as QueryExecutionError).sqlState).toBe("42704");
        });
    });

    describe("vector", () => {
        liveTest("a stored vector reads back as NUMBERS, where the raw column is the server's own text form", async () => {
            const { decoded, raw } = await withConnection(async (connection) => ({
                decoded: await connection.from(documents).where(documents.plan.eq("pro")).value(documents.embedding),
                raw: await connection.select<{ embedding: string }>(
                    "select embedding::text as embedding from voltis_live_qb_families where plan = 'pro'"
                ),
            }));

            expect(decoded).toEqual([1, 0, 0]);
            expect(raw[0]?.embedding).toBe("[1,0,0]");
        });

        liveTest("the distance operators order rows by the metric the server computes", async () => {
            const rows = await withConnection(
                async (connection) => await connection
                    .from(documents)
                    .select(documents.plan)
                    .orderBy(documents.embedding.l2Distance([1, 0, 0]).asc())
                    .get()
            );

            expect(rows.map((row) => (row as { plan: string }).plan)).toEqual(["pro", "free"]);
        });

        liveTest.each([
            ["a vector of the wrong dimension", "select embedding <-> '[1,0]'::vector as d from voltis_live_qb_families", "different vector dimensions"],
            ["a NaN component", "select '[1,NaN,0]'::vector", "NaN not allowed"],
            ["an infinite component", "select '[1,Infinity,0]'::vector", "infinite value not allowed"],
        ])("%s is refused by the SERVER as a data exception — the builder's own refusals mirror what the extension enforces", async (_label, sql, phrase) => {
            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(() => connection.select(sql))
            );

            expect(rejection).toBeInstanceOf(QueryExecutionError);
            expect((rejection as QueryExecutionError).sqlState).toBe("22000");
            expect((rejection as Error).message).toContain(phrase);
        });
    });
});
