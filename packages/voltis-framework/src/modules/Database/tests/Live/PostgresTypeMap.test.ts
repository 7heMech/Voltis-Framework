import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { Instant } from "@voltis/modules/DateTime/Instant";
import { IsoPrecision } from "@voltis/modules/DateTime/Types/IsoPrecision";
import { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "@voltis/modules/DateTime/LocalTime";
import { LiveDatabaseHarness } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { UnrepresentableTemporalValueError } from "@voltis/modules/Database/Errors/UnrepresentableTemporalValueError";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { QueryExecutionError } from "@voltis/modules/Database/Errors/QueryExecutionError";
import { SqlFragment } from "@voltis/modules/Database/Sql/SqlFragment";
import { TaggedSqlCompiler } from "@voltis/modules/Database/Sql/TaggedSqlCompiler";
import { liveDatabaseTestsEnabled } from "@voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import type { SqlInterpolation } from "@voltis/modules/Database/Types/SqlInterpolation";

/**
 * The pinned type map proven over the real wire, in both directions:
 * what each Postgres type arrives as, and what each `DatabaseValue`
 * shape is sent as. The unit tier pins the parser table; this file is
 * where the whole path — pg's serialisation, the server, and the
 * pinned parsers — is held to the same answers.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "type_map" });

const taggedCompiler = new TaggedSqlCompiler(new PostgresDialect());

function fragmentOf(strings: TemplateStringsArray, ...values: SqlInterpolation[]): SqlFragment
{
    return new SqlFragment(strings, values);
}

/** The astral-and-diacritic probe: 🙂 (surrogate pair), é, päö, 中. */
const UNICODE_PROBE = "🙂 é päö 中";

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw(
        "create table voltis_live_types_probe ("
        + "id serial primary key, "
        + "big_count int8, "
        + "note text)"
    );
});

afterAll(async () => {
    await harness.stop();
});

describe("the pinned type map over the real wire", () => {
    liveTest("every pinned incoming scalar arrives as its documented shape — one row, thirteen answers", async () => {
        const preciseCount = 9_007_199_254_740_993n; // 2^53 + 1 — the value number cannot hold.
        const sentBytes = new Uint8Array([0x01, 0x02, 0xfe]);
        const sentAt = new Date("2026-08-21T12:34:56.789Z");
        const sentDocument = { a: 1, b: [true, null] };

        const result = await harness.adminExecute(
            "select "
            + "42::int2 as small_number, 42::int4 as regular_number, "
            + "$1::int8 as big_number, 1.5::float8 as floating_number, "
            + "'123456789012345678901234567890.5'::numeric as precise_number, "
            + "true as flag, 'héllo 🙂'::text as label, "
            + "'a3f1c9e2-0000-4000-8000-000000000000'::uuid as external_id, "
            + "$2::timestamptz as captured_at, '2026-01-31'::date as born_on, "
            + "$3::jsonb as document, $4::bytea as payload, "
            + "array[1,2,3]::int4[] as small_numbers",
            [preciseCount, sentAt, sentDocument, sentBytes]
        );
        const row = result.rows[0] as Record<string, unknown>;

        expect(row["small_number"]).toBe(42);
        expect(row["regular_number"]).toBe(42);
        expect(row["big_number"]).toBe("9007199254740993");
        expect(row["floating_number"]).toBe(1.5);
        expect(row["precise_number"]).toBe("123456789012345678901234567890.5");
        expect(row["flag"]).toBe(true);
        expect(row["label"]).toBe("héllo 🙂");
        expect(row["external_id"]).toBe("a3f1c9e2-0000-4000-8000-000000000000");
        expect(row["captured_at"]).toBeInstanceOf(Instant);
        expect((row["captured_at"] as Instant).toEpochMilliseconds()).toBe(sentAt.getTime());
        expect(row["born_on"]).toBeInstanceOf(LocalDate);
        expect((row["born_on"] as LocalDate).toIso()).toBe("2026-01-31");
        expect(row["document"]).toEqual(sentDocument);
        expect(row["payload"]).toBeInstanceOf(Uint8Array);
        expect(Array.from(row["payload"] as Uint8Array)).toEqual([1, 2, 254]);
        expect(row["small_numbers"]).toEqual([1, 2, 3]);
    });

    liveTest("numeric arithmetic that IEEE 754 cannot represent survives as a string — 0.1 + 0.2 is exactly 0.3", async () => {
        const result = await harness.adminExecute(
            "select 0.1::numeric + 0.2::numeric as sum_value"
        );

        expect(result.rows[0]?.["sum_value"]).toBe("0.3");
    });

    liveTest("array element conversions follow the element's own pin — int4[] to numbers, int8[] and text[] to strings", async () => {
        const result = await harness.adminExecute(
            "select array[1,2]::int4[] as exact_numbers, "
            + "array[9007199254740993]::int8[] as precise_numbers, "
            + "array['a','b']::text[] as labels"
        );

        expect(result.rows[0]?.["exact_numbers"]).toEqual([1, 2]);
        expect(result.rows[0]?.["precise_numbers"]).toEqual(["9007199254740993"]);
        expect(result.rows[0]?.["labels"]).toEqual(["a", "b"]);
    });

    liveTest("a planted prototype-pollution document is defanged on read — jsonb, json and jsonb[] all strip the vectors over the real wire", async () => {
        // The document is authored server-side as a literal cast, so
        // it reaches the parsers exactly as an attacker-stored row
        // would. The sibling keys prove strip surgically removes the
        // vectors and nothing else.
        const result = await harness.adminExecute(
            "select "
            + `'{"__proto__": {"polluted": true}, "keep": 1}'::jsonb as stored_jsonb, `
            + `'{"constructor": {"prototype": {"polluted": true}}, "keep": 2}'::json as stored_json, `
            + `array['{"__proto__": {"polluted": true}, "keep": 3}'::jsonb] as stored_jsonb_array`
        );
        const row = result.rows[0] as Record<string, unknown>;

        const storedJsonb = row["stored_jsonb"] as Record<string, unknown>;
        const storedJson = row["stored_json"] as Record<string, unknown>;
        const storedArrayElement = (row["stored_jsonb_array"] as Record<string, unknown>[])[0];

        expect(Object.hasOwn(storedJsonb, "__proto__")).toBe(false);
        expect(storedJsonb["keep"]).toBe(1);
        expect(Object.hasOwn(storedJson, "constructor")).toBe(false);
        expect(storedJson["keep"]).toBe(2);
        expect(Object.hasOwn(storedArrayElement, "__proto__")).toBe(false);
        expect(storedArrayElement["keep"]).toBe(3);

        // The end-to-end point: merging what the driver returned can
        // no longer pollute anything.
        const merged = Object.assign({}, storedJsonb);
        expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
    });

    liveTest("an outgoing bigint parameter beyond 2^53 lands exactly and reads back as its string self", async () => {
        const inserted = await harness.adminExecute(
            "insert into voltis_live_types_probe (big_count) values ($1) returning big_count",
            [9_007_199_254_740_993n]
        );

        expect(inserted.rows[0]?.["big_count"]).toBe("9007199254740993");

        // Server-side arithmetic proves the exact value arrived — a
        // lossy 9007199254740992 would answer 9007199254740993 here.
        const incremented = await harness.adminExecute(
            "select big_count + 1 as one_more from voltis_live_types_probe where big_count = $1",
            ["9007199254740993"]
        );

        expect(incremented.rows[0]?.["one_more"]).toBe("9007199254740994");
    });

    liveTest("unicode survives the wire byte-faithfully through execute — the server counts the same UTF-8 bytes the client sent", async () => {
        const expectedByteCount = Buffer.byteLength(UNICODE_PROBE, "utf8");

        const echoed = await harness.adminExecute(
            "select $1::text as echoed, octet_length($1::text) as byte_count, length($1::text) as code_point_count",
            [UNICODE_PROBE]
        );

        expect(echoed.rows[0]?.["echoed"]).toBe(UNICODE_PROBE);
        expect(echoed.rows[0]?.["byte_count"]).toBe(expectedByteCount);
        // Postgres length() counts CHARACTERS (code points): the
        // emoji is one, despite being two UTF-16 units client-side.
        expect(echoed.rows[0]?.["code_point_count"]).toBe([...UNICODE_PROBE].length);

        const roundTripped = await harness.adminExecute(
            "insert into voltis_live_types_probe (note) values ($1) returning note",
            [UNICODE_PROBE]
        );

        expect(roundTripped.rows[0]?.["note"]).toBe(UNICODE_PROBE);
    });

    liveTest("unicode survives the tagged-template path identically — compiled binds are the same wire route", async () => {
        const compiledProbe = taggedCompiler.compile(fragmentOf`select ${UNICODE_PROBE}::text as echoed`);
        const connection = await harness.openConnection({ applicationName: "voltis-live-tagged-probe" });

        try
        {
            const echoed = await connection.execute(compiledProbe);

            expect(echoed.rows[0]?.["echoed"]).toBe(UNICODE_PROBE);
        }
        finally
        {
            await connection.close();
        }
    });

    liveTest("a NUL inside a text parameter is rejected by the server as a QUERY failure the connection survives", async () => {
        // "a\x00b" carries U+0000 — Postgres text can never hold it,
        // and the honest outcome is the server's 22021 (character not
        // in repertoire), not silent truncation at the first byte.
        const noteWithNul = "a\x00b";
        expect(noteWithNul.charCodeAt(1)).toBe(0);

        let observedRejection: unknown = null;

        try
        {
            await harness.adminExecute(
                "insert into voltis_live_types_probe (note) values ($1)",
                [noteWithNul]
            );
        }
        catch (thrown)
        {
            observedRejection = thrown;
        }

        expect(observedRejection).toBeInstanceOf(QueryExecutionError);
        expect((observedRejection as QueryExecutionError).sqlState).toBe("22021");

        const stillAlive = await harness.adminExecute("select 1 as still_alive");
        expect(stillAlive.rows[0]?.["still_alive"]).toBe(1);
    });

    liveTest("the session's datestyle is pinned to ISO — the temporal parsers' text forms are negotiated, never a server default", async () => {
        const result = await harness.adminExecute("show datestyle");

        expect(String(result.rows[0]?.["DateStyle"])).toContain("ISO");
    });

    liveTest("all four temporal primitives round-trip a real table — bound as native temporal literals, read back as themselves", async () => {
        // The write side is the never-JSON guarantee: each primitive
        // binds as its temporal literal and lands in a genuinely
        // temporal column, proven by reading the stored value back
        // with ::text casts alongside the primitive reads.
        await harness.adminExecuteRaw(
            "create table voltis_live_temporal_probe ("
            + "id int primary key, held_at timestamptz, wall_at timestamp, on_day date, at_time time)"
        );
        await harness.adminExecute(
            "insert into voltis_live_temporal_probe values ($1, $2, $3, $4, $5)",
            [
                1,
                Instant.fromIso("2026-08-26T13:45:00.123Z"),
                LocalDateTime.of(2026, 8, 26, 13, 45, 0, 123),
                LocalDate.of(2026, 8, 26),
                LocalTime.of(13, 45, 0, 123),
            ]
        );

        const readBack = await harness.adminExecute(
            "select held_at, wall_at, on_day, at_time, "
            + "wall_at::text as wall_text, on_day::text as day_text "
            + "from voltis_live_temporal_probe where id = 1"
        );
        const row = readBack.rows[0] as Record<string, unknown>;

        expect(row["held_at"]).toBeInstanceOf(Instant);
        expect((row["held_at"] as Instant).toEpochMilliseconds())
            .toBe(Instant.fromIso("2026-08-26T13:45:00.123Z").toEpochMilliseconds());
        expect(row["wall_at"]).toBeInstanceOf(LocalDateTime);
        expect((row["wall_at"] as LocalDateTime).toIso({ precision: IsoPrecision.Milliseconds }))
            .toBe("2026-08-26T13:45:00.123");
        expect(row["on_day"]).toBeInstanceOf(LocalDate);
        expect((row["on_day"] as LocalDate).toIso()).toBe("2026-08-26");
        expect(row["at_time"]).toBeInstanceOf(LocalTime);
        expect((row["at_time"] as LocalTime).toIso({ precision: IsoPrecision.Milliseconds })).toBe("13:45:00.123");

        // The stored column values themselves are plain temporal text
        // — no JSON quoting anywhere near them.
        expect(row["wall_text"]).toBe("2026-08-26 13:45:00.123");
        expect(row["day_text"]).toBe("2026-08-26");
    });

    liveTest("temporal arrays arrive as primitive elements over the real wire — date[] and time[]", async () => {
        const result = await harness.adminExecute(
            "select array['2026-08-26','2024-02-29']::date[] as days, "
            + "array['13:45:00.123456']::time[] as times, "
            + "array[null, '2026-08-26']::date[] as days_with_null"
        );
        const row = result.rows[0] as Record<string, unknown>;

        expect((row["days"] as readonly LocalDate[])[0].toIso()).toBe("2026-08-26");
        expect((row["days"] as readonly LocalDate[])[1].toIso()).toBe("2024-02-29");
        expect((row["times"] as readonly LocalTime[])[0].toIso({ precision: IsoPrecision.Milliseconds }))
            .toBe("13:45:00.123");
        expect((row["days_with_null"] as readonly (LocalDate | null)[])[0]).toBe(null);
    });

    liveTest("infinity and BC values fail LOUD as UnrepresentableTemporalValueError — and the connection survives", async () => {
        const infinityRejection = await harness.adminExecute("select 'infinity'::date as bad_day").then(
            () => null,
            (reason: unknown) => reason
        );
        const bcRejection = await harness.adminExecute("select '0043-01-01 BC'::date as bad_day").then(
            () => null,
            (reason: unknown) => reason
        );

        expect(infinityRejection).toBeInstanceOf(UnrepresentableTemporalValueError);
        expect((infinityRejection as UnrepresentableTemporalValueError).postgresTypeName).toBe("date");
        expect(bcRejection).toBeInstanceOf(UnrepresentableTemporalValueError);

        const stillAlive = await harness.adminExecute("select 1 as still_alive");
        expect(stillAlive.rows[0]?.["still_alive"]).toBe(1);
    });

    liveTest("a time past the year 9999 is written and read back in every temporal column, up to the latest Instant", async () => {
        // Regression: an Instant past 9999 was sent as `+010000-…`, which
        // Postgres refused (22009), though such a value read back fine,
        // so a row holding one could not be written back.
        await harness.adminExecuteRaw(
            "create table voltis_live_far_year_probe (id int primary key, held_at timestamptz, wall_at timestamp, on_day date)"
        );
        await harness.adminExecute(
            "insert into voltis_live_far_year_probe values ($1, $2, $3, $4), ($5, $6, $7, $8)",
            [
                1, Instant.fromIso("+010000-01-01T00:00:00.001Z"), LocalDateTime.of(10000, 1, 1, 0, 0, 0, 1), LocalDate.of(10000, 1, 1),
                2, Instant.LATEST, LocalDateTime.of(275760, 9, 13, 0, 0, 0, 0), LocalDate.of(275760, 9, 13),
            ]
        );

        const readBack = await harness.adminExecute(
            "select id, held_at, wall_at, on_day, held_at::text as held_text, wall_at::text as wall_text "
            + "from voltis_live_far_year_probe order by id"
        );
        const [tenThousand, latest] = readBack.rows as Record<string, unknown>[];

        expect((tenThousand?.["held_at"] as Instant).toEpochMilliseconds())
            .toBe(Instant.fromIso("+010000-01-01T00:00:00.001Z").toEpochMilliseconds());
        expect(tenThousand?.["held_text"]).toBe("10000-01-01 00:00:00.001+00");
        expect((tenThousand?.["wall_at"] as LocalDateTime).toIso({ precision: IsoPrecision.Milliseconds }))
            .toBe("10000-01-01T00:00:00.001");
        expect(tenThousand?.["wall_text"]).toBe("10000-01-01 00:00:00.001");
        expect((tenThousand?.["on_day"] as LocalDate).toIso()).toBe("10000-01-01");
        expect((latest?.["held_at"] as Instant).equals(Instant.LATEST)).toBe(true);
        expect(latest?.["held_text"]).toBe("275760-09-13 00:00:00+00");
        expect((latest?.["on_day"] as LocalDate).toIso()).toBe("275760-09-13");

        // Read back and written again, as an UPDATE from a loaded row does.
        await harness.adminExecute(
            "update voltis_live_far_year_probe set held_at = $1 where id = 1",
            [tenThousand?.["held_at"] as Instant]
        );
        const rewritten = await harness.adminExecute("select held_at::text as held_text from voltis_live_far_year_probe where id = 1");

        expect(rewritten.rows[0]?.["held_text"]).toBe("10000-01-01 00:00:00.001+00");
    });

    liveTest("a stored date past the latest LocalDate fails LOUD as UnrepresentableTemporalValueError — and the connection survives", async () => {
        // Postgres stores dates to the year 5874897; a LocalDate holds
        // them to 275760-09-13, the latest Instant's date. Regression: the
        // rest of September 275760 read as dates past it, and a later year
        // failed with an error naming Luxon.
        for (const literal of ["'275760-09-14'::date", "'300000-01-01'::date", "'275760-09-14 00:00:00'::timestamp"])
        {
            const rejection = await harness.adminExecute(`select ${literal} as far_off`).then(
                () => null,
                (reason: unknown) => reason
            );

            expect(rejection).toBeInstanceOf(UnrepresentableTemporalValueError);
        }

        const latest = await harness.adminExecute("select '275760-09-13'::date as latest_day");
        expect((latest.rows[0]?.["latest_day"] as LocalDate).equals(LocalDate.MAX)).toBe(true);

        const stillAlive = await harness.adminExecute("select 1 as still_alive");
        expect(stillAlive.rows[0]?.["still_alive"]).toBe(1);
    });

    liveTest("an Instant before the year 1 is refused by the server, loudly, and the connection survives", async () => {
        const rejection = await harness.adminExecute("select $1::timestamptz as too_early", [Instant.EARLIEST]).then(
            () => null,
            (reason: unknown) => reason
        );

        // A data exception, never a value read as another time: which one
        // depends on the year's digits (22009 here, 22007 for year -1).
        expect(rejection).toBeInstanceOf(QueryExecutionError);
        expect((rejection as QueryExecutionError).sqlState?.startsWith("22")).toBe(true);

        const stillAlive = await harness.adminExecute("select 1 as still_alive");
        expect(stillAlive.rows[0]?.["still_alive"]).toBe(1);
    });

    liveTest("timetz stays a delegated raw string — the documented shape for the type even Postgres discourages", async () => {
        const result = await harness.adminExecute("select '13:45:00+02'::timetz as odd_time");

        expect(typeof result.rows[0]?.["odd_time"]).toBe("string");
    });
});
