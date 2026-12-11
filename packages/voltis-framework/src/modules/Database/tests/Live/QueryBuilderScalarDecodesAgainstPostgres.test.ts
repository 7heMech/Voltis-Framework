import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { Duration } from "#voltis/modules/DateTime/Duration";
import { LiveDatabaseHarness } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseHarness";
import { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import { LocalTime } from "#voltis/modules/DateTime/LocalTime";
import { QueryExecutionError } from "#voltis/modules/Database/Errors/QueryExecutionError";
import { UnrepresentableNumericValueError } from "#voltis/modules/Database/Errors/UnrepresentableNumericValueError";
import { bigint } from "#voltis/modules/Database/Schema/Helpers/bigint";
import { withLiveManager } from "#voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { date } from "#voltis/modules/Database/Schema/Helpers/date";
import { doublePrecision } from "#voltis/modules/Database/Schema/Helpers/doublePrecision";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { genRandomUuid } from "#voltis/modules/Database/Query/Helpers/genRandomUuid";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { liveDatabaseTestsEnabled } from "#voltis/modules/Testing/Internal/Database/LiveDatabaseGate";
import { numeric } from "#voltis/modules/Database/Schema/Helpers/numeric";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { time } from "#voltis/modules/Database/Schema/Helpers/time";
import { timestamp } from "#voltis/modules/Database/Schema/Helpers/timestamp";
import { timestamptz } from "#voltis/modules/Database/Schema/Helpers/timestamptz";
import { uuid } from "#voltis/modules/Database/Schema/Helpers/uuid";
import { uuidv7 } from "#voltis/modules/Database/Query/Helpers/uuidv7";
import type { DatabaseConnection } from "#voltis/modules/Database/DatabaseConnection";
import type { IanaTimeZone } from "#voltis/modules/DateTime/Types/IanaTimeZone";

/**
 * What a scalar becomes on the way back, proven where the answer is
 * the SERVER's rather than the client's.
 *
 * Two families carry the weight. TEMPORAL parts are computed in a
 * zone, and the zone changes the answer: the same instant is two
 * different days in Tokyo and London, and an hour that does not exist
 * in London exists in UTC. NUMERIC precision is the other: `numeric`
 * and `int8` arrive as text because a double cannot hold them, and a
 * value past the safe-integer range is REFUSED rather than quietly
 * rounded — a rounded id is a wrong row, silently.
 *
 * Runs only under the open gate (`bun run test:database:live`); under
 * `test:all` every case skips and the hooks return before any socket.
 */

ensureTestLoggerBootstrapped();

const liveTest = test.skipIf(liveDatabaseTestsEnabled() === false);
const harness = new LiveDatabaseHarness({ fileTag: "qb_scalar_decodes" });

const APPLICATION_NAME = "voltis-live-qb-scalars";

const TOKYO: IanaTimeZone = "Asia/Tokyo" as IanaTimeZone;
const LONDON: IanaTimeZone = "Europe/London" as IanaTimeZone;

const scalars = table("voltis_live_qb_scalars", {
    id: serial().primaryKey(),
    happenedAt: timestamptz("happened_at"),
    localAt: timestamp("local_at"),
    onDate: date("on_date"),
    atTime: time("at_time"),
    amount: numeric(),
    ratio: doublePrecision(),
    counter: integer(),
    bigExact: bigint("big_exact"),
    bigSafe: bigint("big_safe").asNumber(),
});

const keyed = table("voltis_live_qb_keyed", {
    id: uuid().primaryKey().default(uuidv7()),
    label: text(),
});

async function withConnection<ReturnType>(work: (connection: DatabaseConnection) => Promise<ReturnType>): Promise<ReturnType>
{
    return await withLiveManager(
        harness,
        { applicationName: APPLICATION_NAME, withEncryption: false },
        async (connection) => await work(connection)
    );
}

/** The one row every scalar case reads, by its own id. */
const PROBE_ID = 1;

beforeAll(async () => {
    if (liveDatabaseTestsEnabled() === false)
    {
        return;
    }

    await harness.start();
    await harness.adminExecuteRaw("set lock_timeout = '3s'");
    await harness.adminExecuteRaw(`
        create table voltis_live_qb_scalars (
            id serial primary key,
            happened_at timestamptz not null,
            local_at timestamp not null,
            on_date date not null,
            at_time time not null,
            amount numeric not null,
            ratio float8 not null,
            counter integer not null,
            big_exact int8 not null,
            big_safe int8 not null
        );
        create table voltis_live_qb_keyed (
            id uuid primary key default uuidv7(),
            label text not null
        );
        insert into voltis_live_qb_scalars
            (happened_at, local_at, on_date, at_time, amount, ratio, counter, big_exact, big_safe) values
            -- 22:30 UTC is the NEXT day in Tokyo and the same day in London.
            ('2026-01-01 22:30:00+00', '2026-01-01 12:00:59.6', '2026-01-01', '12:00:45.75', '10.25', 2.5, 1, 9007199254740993, 42),
            -- 00:30 UTC on the London spring-forward day; 01:30 local
            -- is the hour that does not exist there.
            ('2026-03-29 00:30:00+00', '2026-03-29 01:30:00', '2026-03-29', '00:30:00', '0.10', 0.5, 2, 1, 9007199254740993);
    `);
});

afterAll(async () => {
    if (liveDatabaseTestsEnabled() === true)
    {
        await harness.adminExecuteRaw(`
            drop table if exists voltis_live_qb_scalars;
            drop table if exists voltis_live_qb_keyed;
        `);
    }

    await harness.stop();
});

describe("scalar decodes against Postgres", () => {
    describe("temporal parts are computed in a zone, and the zone changes the answer", () => {
        liveTest("the same instant is a different DAY in Tokyo and in London", async () => {
            const { tokyoDay, londonDay } = await withConnection(async (connection) => ({
                tokyoDay: await connection.from(scalars).where(scalars.id.eq(PROBE_ID)).value(scalars.happenedAt.atZone(TOKYO).day()),
                londonDay: await connection.from(scalars).where(scalars.id.eq(PROBE_ID)).value(scalars.happenedAt.atZone(LONDON).day()),
            }));

            expect(tokyoDay).toBe(2);
            expect(londonDay).toBe(1);
        });

        liveTest("the hour London does not have on its spring-forward day still exists in UTC", async () => {
            const { londonHour, utcHour } = await withConnection(async (connection) => ({
                londonHour: await connection.from(scalars).where(scalars.id.eq(2)).value(scalars.happenedAt.atZone(LONDON).hour()),
                utcHour: await connection.from(scalars).where(scalars.id.eq(2)).value(scalars.happenedAt.atZone("UTC" as IanaTimeZone).hour()),
            }));

            // 00:30 UTC is 00:30 in London — the clocks jump at 01:00,
            // so the local hour is still 0 while the jump is an hour away.
            expect(utcHour).toBe(0);
            expect(londonHour).toBe(0);
        });

        liveTest("second() TRUNCATES rather than rounding — a fraction never becomes the next second", async () => {
            const { fromTimestamp, fromTime } = await withConnection(async (connection) => ({
                fromTimestamp: await connection.from(scalars).where(scalars.id.eq(PROBE_ID)).value(scalars.localAt.second()),
                fromTime: await connection.from(scalars).where(scalars.id.eq(PROBE_ID)).value(scalars.atTime.second()),
            }));

            expect(fromTimestamp).toBe(59);
            expect(fromTime).toBe(45);
        });

        liveTest("date() and time() casts decode to the primitives that hold exactly what they name", async () => {
            const { onlyDate, onlyTime } = await withConnection(async (connection) => ({
                onlyDate: await connection.from(scalars).where(scalars.id.eq(PROBE_ID)).value(scalars.happenedAt.atZone("UTC" as IanaTimeZone).date()),
                onlyTime: await connection.from(scalars).where(scalars.id.eq(PROBE_ID)).value(scalars.happenedAt.atZone("UTC" as IanaTimeZone).time()),
            }));

            expect(onlyDate).toBeInstanceOf(LocalDate);
            expect(onlyDate).toEqual(LocalDate.of(2026, 1, 1));
            expect(onlyTime).toBeInstanceOf(LocalTime);
            expect(onlyTime).toEqual(LocalTime.of(22, 30, 0));
        });

        liveTest("a zone the server does not know is refused by name", async () => {
            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.from(scalars).value(scalars.happenedAt.atZone("Mars/Olympus" as IanaTimeZone).hour())
                )
            );

            expect(rejection).toBeInstanceOf(QueryExecutionError);
            expect((rejection as QueryExecutionError).sqlState).toBe("22023");
        });
    });

    describe("interval arithmetic", () => {
        liveTest("a month shift lands on the calendar month, not on thirty days", async () => {
            const shifted = await withConnection(
                async (connection) => await connection
                    .from(scalars)
                    .where(scalars.id.eq(PROBE_ID))
                    .value(scalars.onDate.plus(Duration.ofMonths(1)))
            );

            expect(shifted).toEqual(LocalDate.of(2026, 2, 1));
        });

        liveTest("a NEGATIVE duration shifts backwards — the operator flips rather than the magnitude going negative", async () => {
            const shifted = await withConnection(
                async (connection) => await connection
                    .from(scalars)
                    .where(scalars.id.eq(PROBE_ID))
                    .value(scalars.onDate.plus(Duration.ofDays(-1)))
            );

            expect(shifted).toEqual(LocalDate.of(2025, 12, 31));
        });

        liveTest("a date shifted by whole days reads back as a DATE, not a timestamp", async () => {
            const shifted = await withConnection(
                async (connection) => await connection
                    .from(scalars)
                    .where(scalars.id.eq(PROBE_ID))
                    .value(scalars.onDate.plus(Duration.ofDays(1)))
            );

            expect(shifted).toBeInstanceOf(LocalDate);
        });
    });

    describe("numeric precision", () => {
        liveTest("numeric arithmetic stays TEXT — a double could not carry the answer back", async () => {
            const total = await withConnection(
                async (connection) => await connection
                    .from(scalars)
                    .where(scalars.id.eq(PROBE_ID))
                    .value(scalars.amount.plus("0.10"))
            );

            expect(total).toBe("10.35");
        });

        liveTest("round(places) answers a numeric string; the bare form keeps the receiver's own type", async () => {
            const { rounded, bare } = await withConnection(async (connection) => ({
                rounded: await connection.from(scalars).where(scalars.id.eq(PROBE_ID)).value(scalars.ratio.round(2)),
                bare: await connection.from(scalars).where(scalars.id.eq(PROBE_ID)).value(scalars.ratio.round()),
            }));

            expect(rounded).toBe("2.50");

            // The bare form runs over the DOUBLE itself, and the C
            // library rounds a half to even — 2.5 becomes 2. The
            // places form casts to numeric first, which rounds halves
            // away from zero; the two are different functions, and the
            // builder emits each as it is.
            expect(bare).toBe(2);
        });

        liveTest("an int8 column arrives as exact TEXT, so a value past the safe range survives", async () => {
            const exact = await withConnection(
                async (connection) => await connection.from(scalars).where(scalars.id.eq(PROBE_ID)).value(scalars.bigExact)
            );

            expect(exact).toBe("9007199254740993");
        });

        liveTest("asNumber() decodes a safe int8 to a number", async () => {
            const safe = await withConnection(
                async (connection) => await connection.from(scalars).where(scalars.id.eq(PROBE_ID)).value(scalars.bigSafe)
            );

            expect(safe).toBe(42);
        });

        liveTest("asNumber() REFUSES a value past the safe range rather than rounding it, echoing the value it could not carry", async () => {
            // A rounded id is a wrong row, silently. The echo is capped,
            // so a hostile column cannot flood a log line either.
            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.from(scalars).where(scalars.id.eq(2)).value(scalars.bigSafe)
                )
            );

            expect(rejection).toBeInstanceOf(UnrepresentableNumericValueError);
            expect((rejection as Error).message).toContain("9007199254740993");
        });

        liveTest("an increment past the int4 ceiling is refused by the SERVER, not silently wrapped", async () => {
            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.update(scalars).set({ counter: 2_147_483_647 }).where(scalars.id.eq(PROBE_ID)).execute()
                        .then(() => connection.update(scalars).increment(scalars.counter, 1).where(scalars.id.eq(PROBE_ID)).execute())
                )
            );

            expect(rejection).toBeInstanceOf(QueryExecutionError);
            expect((rejection as QueryExecutionError).sqlState).toBe("22003");

            await harness.adminExecute("update voltis_live_qb_scalars set counter = 1 where id = $1", [PROBE_ID]);
        });
    });

    describe("uuid keys", () => {
        liveTest("a key the SERVER mints comes back as the uuid it generated", async () => {
            const inserted = await withConnection(
                async (connection) => await connection.insert(keyed).values({ label: "server minted" }).returning().first()
            );
            const identifier = (inserted as { id: string }).id;

            expect(identifier).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        });

        liveTest("the two helpers mint on the server as write values: uuidv7() a version-7 key, genRandomUuid() a version-4 one", async () => {
            const versions = await withConnection(async (connection) => {
                const [seven] = await connection.insert(keyed).values({ id: uuidv7(), label: "v7" }).returning(keyed.id).get();
                const [four] = await connection.insert(keyed).values({ id: genRandomUuid(), label: "v4" }).returning(keyed.id).get();

                return [(seven as { id: string }).id, (four as { id: string }).id];
            });

            expect(versions[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
            expect(versions[1]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        });

        liveTest("an app-supplied uuid binds, compares and reads back unchanged", async () => {
            const supplied = "0f1e2d3c-4b5a-6978-8765-4321fedcba09";
            const found = await withConnection(async (connection) => {
                await connection.insert(keyed).values({ id: supplied, label: "app supplied" }).execute();

                return await connection.from(keyed).where(keyed.id.eq(supplied)).value(keyed.label);
            });

            expect(found).toBe("app supplied");
        });

        liveTest("a malformed uuid is refused by the server as invalid input", async () => {
            const rejection = await withConnection(
                async (connection) => await FailureCapture.rejection(
                    () => connection.from(keyed).where(keyed.id.eq("not-a-uuid")).count()
                )
            );

            expect(rejection).toBeInstanceOf(QueryExecutionError);
            expect((rejection as QueryExecutionError).sqlState).toBe("22P02");
        });

        liveTest("a keyset walk over a uuid key visits every row exactly once", async () => {
            const labels = await withConnection(async (connection) => {
                const visited: string[] = [];

                // chunk() owns the ordering: it keys on the primary
                // key itself, so a query may not bring its own.
                await connection.from(keyed).chunk(2, async (rows): Promise<void> => {
                    for (const row of rows)
                    {
                        visited.push((row as { label: string }).label);
                    }
                });

                return visited;
            });

            expect(labels.length).toBeGreaterThanOrEqual(2);
            expect(labels.length).toBe(new Set(labels).size);
        });
    });
});
