import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { InstanceTimeDescriber } from "#voltis/modules/Console/ServerControl/InstanceTimeDescriber";
import { Clock, Instant } from "#voltis/modules/DateTime/main";

/**
 * `InstanceTimeDescriber` renders the timestamps a detached process
 * records in its status file for `server:status` and `queue:status`: a
 * heartbeat's age, the instance's uptime, and how long until a failing
 * worker restarts. `ServerStatusCommand.test.ts` already pins, through the
 * server's status box, the unparseable "unknown", a heartbeat five seconds
 * ahead, and the uptime tiers by their first unit. This file pins the
 * exact strings at every rounding and tier boundary on a frozen clock,
 * and that nothing from a hostile timestamp ever reaches the rendered
 * text, since status files are user-writable.
 */

const NOW_ISO = "2026-11-12T10:00:00.000Z";
const NOW_EPOCH_MS = Date.parse(NOW_ISO);

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** A timestamp that does not parse, carrying an escape sequence that must never be echoed. */
const HOSTILE_TIMESTAMP = "\x1B]0;retitled\x07not-a-timestamp";

/** The ISO timestamp `ageMs` before the frozen now, negative for one after it. */
function isoAgedBy(ageMs: number): string
{
    return new Date(NOW_EPOCH_MS - ageMs).toISOString();
}

beforeEach(() =>
{
    Clock.freeze(Instant.fromIso(NOW_ISO));
});

afterEach(() =>
{
    Clock.restore();
});

describe("InstanceTimeDescriber.describeAge — a heartbeat's age, rounded to the nearest second", () =>
{
    const pastAges: ReadonlyArray<readonly [ageMs: number, rendered: string]> = [
        [0, "0s ago"],
        [499, "0s ago"],
        [500, "1s ago"],
        [30 * SECOND_MS, "30s ago"],
        [59_999, "60s ago"],
    ];

    for (const [ageMs, rendered] of pastAges)
    {
        test(`a timestamp ${ageMs} ms ago renders "${rendered}"`, () =>
        {
            expect(InstanceTimeDescriber.describeAge(isoAgedBy(ageMs))).toBe(rendered);
        });
    }

    test("an age of an hour stays in seconds, so a heartbeat's age is always read in one unit", () =>
    {
        expect(InstanceTimeDescriber.describeAge(isoAgedBy(HOUR_MS))).toBe("3600s ago");
    });

    test("a sub-second skew into the future rounds to zero and renders as \"0s ago\", never as \"-0s ago\" or a zero-second warning", () =>
    {
        // Half a second ahead rounds to negative zero, which is not less
        // than zero, and a template literal writes it as "0".
        expect(InstanceTimeDescriber.describeAge(isoAgedBy(-499))).toBe("0s ago");
        expect(InstanceTimeDescriber.describeAge(isoAgedBy(-500))).toBe("0s ago");
    });

    test("a timestamp just over half a second ahead renders as one second in the future, with the marker that the clock moved", () =>
    {
        expect(InstanceTimeDescriber.describeAge(isoAgedBy(-501))).toBe("1s in the future (Warning: clock moved)");
    });

    test("a timestamp ten minutes ahead renders its distance honestly rather than clamping to a reassuring \"0s ago\"", () =>
    {
        expect(InstanceTimeDescriber.describeAge(isoAgedBy(-10 * MINUTE_MS))).toBe("600s in the future (Warning: clock moved)");
    });

    test("a timestamp that does not parse renders \"unknown\", and nothing of the timestamp reaches the text", () =>
    {
        expect(InstanceTimeDescriber.describeAge(HOSTILE_TIMESTAMP)).toBe("unknown");
    });
});

describe("InstanceTimeDescriber.describeUptime — whole elapsed units, never rounded up", () =>
{
    const uptimes: ReadonlyArray<readonly [description: string, uptimeMs: number, rendered: string]> = [
        ["no time at all", 0, "0s"],
        ["just under a minute, which stays in seconds rather than rounding up", 59_999, "59s"],
        ["exactly a minute", MINUTE_MS, "1m 0s"],
        ["just under an hour", HOUR_MS - 1, "59m 59s"],
        ["exactly an hour, which drops the seconds", HOUR_MS, "1h 0m"],
        ["just under a day", DAY_MS - 1, "23h 59m"],
        ["exactly a day, which drops the seconds and keeps the hours and minutes", DAY_MS, "1d 0h 0m"],
        ["a day, an hour, a minute and a second, each unit read on its own", DAY_MS + HOUR_MS + MINUTE_MS + SECOND_MS, "1d 1h 1m"],
        ["four hundred days, which stays in days rather than moving to years", 400 * DAY_MS, "400d 0h 0m"],
    ];

    for (const [description, uptimeMs, rendered] of uptimes)
    {
        test(`an uptime of ${description} renders "${rendered}"`, () =>
        {
            expect(InstanceTimeDescriber.describeUptime(isoAgedBy(uptimeMs))).toBe(rendered);
        });
    }

    // Regression: a start time in the future was clamped to "0s", a
    // reassuring uptime for a status file whose clock had moved.
    test("regression: a start time in the future renders how far ahead it is, with the marker that the clock moved, never \"0s\" or a negative uptime", () =>
    {
        expect(InstanceTimeDescriber.describeUptime(isoAgedBy(-(5 * MINUTE_MS + 30 * SECOND_MS))))
            .toBe("5m 30s in the future (Warning: clock moved)");
        expect(InstanceTimeDescriber.describeUptime(isoAgedBy(-(DAY_MS + HOUR_MS))))
            .toBe("1d 1h 0m in the future (Warning: clock moved)");
    });

    test("a sub-second skew into the future rounds to zero and renders \"0s\", as a heartbeat's age does, and just over half a second ahead is marked", () =>
    {
        expect(InstanceTimeDescriber.describeUptime(isoAgedBy(-1))).toBe("0s");
        expect(InstanceTimeDescriber.describeUptime(isoAgedBy(-500))).toBe("0s");
        expect(InstanceTimeDescriber.describeUptime(isoAgedBy(-501))).toBe("1s in the future (Warning: clock moved)");
    });

    test("a start time that does not parse renders \"unknown\", and nothing of the timestamp reaches the text", () =>
    {
        expect(InstanceTimeDescriber.describeUptime(HOSTILE_TIMESTAMP)).toBe("unknown");
    });
});

describe("InstanceTimeDescriber.describeUntil — a time still to come, in whole seconds rounded up", () =>
{
    test("a time exactly now renders \"now\"", () =>
    {
        expect(InstanceTimeDescriber.describeUntil(NOW_ISO)).toBe("now");
    });

    test("a time already passed renders \"now\", since a restart that was due is due", () =>
    {
        expect(InstanceTimeDescriber.describeUntil(isoAgedBy(10 * SECOND_MS))).toBe("now");
    });

    test("a time one millisecond away renders \"in 1s\", never \"in 0s\"", () =>
    {
        expect(InstanceTimeDescriber.describeUntil(isoAgedBy(-1))).toBe("in 1s");
    });

    test("a time exactly a second away renders \"in 1s\", and one millisecond more renders \"in 2s\"", () =>
    {
        expect(InstanceTimeDescriber.describeUntil(isoAgedBy(-SECOND_MS))).toBe("in 1s");
        expect(InstanceTimeDescriber.describeUntil(isoAgedBy(-(SECOND_MS + 1)))).toBe("in 2s");
    });

    test("a time a minute away stays in seconds: a restart at the 60 s backoff cap renders \"in 60s\"", () =>
    {
        expect(InstanceTimeDescriber.describeUntil(isoAgedBy(-MINUTE_MS))).toBe("in 60s");
    });

    test("a time that does not parse renders \"at an unknown time\", and nothing of the timestamp reaches the text", () =>
    {
        expect(InstanceTimeDescriber.describeUntil(HOSTILE_TIMESTAMP)).toBe("at an unknown time");
    });
});
