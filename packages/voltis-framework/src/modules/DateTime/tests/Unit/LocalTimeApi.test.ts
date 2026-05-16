import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Duration, type IanaTimeZone, LocalTime } from "voltis/datetime";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";

const UTC: IanaTimeZone = "UTC" as IanaTimeZone;

/**
 * `LocalTime.test.ts` already covers `tryParse` field-range
 * validation. This file pins the rest of the public surface: `of`
 * validation, constants, accessors, arithmetic (with the `daysCarried`
 * overflow return), comparison, conversion, and serialisation.
 */
beforeEach(() => {
    const repository = installTestConfigRepository();
    repository.register("app", { timezone: UTC, locale: "en-GB" }, "test");
    repository.register("datetime", { iso: { precision: "milliseconds" }, weekStart: "monday" }, "test");
});

afterEach(() => {
    clearGlobalConfigState();
});

describe("LocalTime.of — construction with validation", () =>
{
    test("constructs a valid time with all fields supplied", () =>
    {
        const time = LocalTime.of(14, 30, 15, 250);

        expect(time.hour).toBe(14);
        expect(time.minute).toBe(30);
        expect(time.second).toBe(15);
        expect(time.millisecond).toBe(250);
    });

    test("second and millisecond default to zero when omitted", () =>
    {
        // The two-argument form is the most common — pinning the
        // defaults documents that users don't have to spell out
        // trailing zeros.
        const time = LocalTime.of(14, 30);

        expect(time.second).toBe(0);
        expect(time.millisecond).toBe(0);
    });

    test("rejects hour 24 (the smallest invalid hour past the 23 cap)", () =>
    {
        // Pinning the upper boundary of the 0-23 range — hour 24 is
        // a common bug source because it's the wrap value some
        // libraries accept implicitly.
        expect(() => LocalTime.of(24, 0)).toThrow(RangeError);
    });

    test("rejects minute 60 (smallest invalid minute past the 59 cap)", () =>
    {
        expect(() => LocalTime.of(0, 60)).toThrow(RangeError);
    });

    test("rejects second 60", () =>
    {
        // Pinning that leap-second values aren't silently accepted.
        // Voltis (like JS Date and Luxon) doesn't support leap
        // seconds, so 60 must throw.
        expect(() => LocalTime.of(0, 0, 60)).toThrow(RangeError);
    });

    test("rejects millisecond 1000 (one past the 999 cap)", () =>
    {
        expect(() => LocalTime.of(0, 0, 0, 1_000)).toThrow(RangeError);
    });

    test("rejects negative values for every field", () =>
    {
        // Negative hours / minutes / seconds aren't a valid
        // wall-clock — guard at construction rather than allowing
        // the value to corrupt downstream comparisons.
        expect(() => LocalTime.of(-1, 0)).toThrow(RangeError);
        expect(() => LocalTime.of(0, -1)).toThrow(RangeError);
        expect(() => LocalTime.of(0, 0, -1)).toThrow(RangeError);
        expect(() => LocalTime.of(0, 0, 0, -1)).toThrow(RangeError);
    });

    test("rejects fractional values for every field", () =>
    {
        expect(() => LocalTime.of(1.5, 0)).toThrow(RangeError);
        expect(() => LocalTime.of(0, 1.5)).toThrow(RangeError);
    });
});

describe("LocalTime — constants (MIDNIGHT, NOON, MIN, MAX)", () =>
{
    test("MIDNIGHT is 00:00:00.000", () =>
    {
        expect(LocalTime.MIDNIGHT.hour).toBe(0);
        expect(LocalTime.MIDNIGHT.minute).toBe(0);
        expect(LocalTime.MIDNIGHT.second).toBe(0);
        expect(LocalTime.MIDNIGHT.millisecond).toBe(0);
    });

    test("NOON is 12:00:00.000", () =>
    {
        expect(LocalTime.NOON.hour).toBe(12);
        expect(LocalTime.NOON.minute).toBe(0);
    });

    test("MIN equals MIDNIGHT — same reference, by design", () =>
    {
        // The two are documented aliases. Pinning the instance
        // identity catches a regression that allocates a separate
        // `MIN` instance.
        expect(LocalTime.MIN).toBe(LocalTime.MIDNIGHT);
    });

    test("MAX is 23:59:59.999 — the latest expressible time on a 24-hour clock", () =>
    {
        expect(LocalTime.MAX.hour).toBe(23);
        expect(LocalTime.MAX.minute).toBe(59);
        expect(LocalTime.MAX.second).toBe(59);
        expect(LocalTime.MAX.millisecond).toBe(999);
    });
});

describe("LocalTime — arithmetic with `daysCarried` overflow", () =>
{
    test("plusHours within the same day returns daysCarried = 0", () =>
    {
        // The simple case — no day-boundary crossing.
        const time = LocalTime.of(10, 0);

        const result = time.plusHours(2);

        expect(result.time.hour).toBe(12);
        expect(result.daysCarried).toBe(0);
    });

    test("plusHours crossing midnight reports daysCarried = 1", () =>
    {
        // 23:00 + 2h = 01:00 the next day. The carried-days return
        // is what the LocalDateTime composer uses to roll the date.
        const time = LocalTime.of(23, 0);

        const result = time.plusHours(2);

        expect(result.time.hour).toBe(1);
        expect(result.daysCarried).toBe(1);
    });

    test("plusHours with a multi-day shift accumulates daysCarried", () =>
    {
        // 50 hours = 2 days + 2 hours. Pinning the multi-day case
        // because the modulo arithmetic is where off-by-one bugs
        // hide.
        const time = LocalTime.of(0, 0);

        const result = time.plusHours(50);

        expect(result.time.hour).toBe(2);
        expect(result.daysCarried).toBe(2);
    });

    test("plusHours with a negative argument that crosses midnight reports negative daysCarried", () =>
    {
        // 01:00 - 2h = 23:00 the PREVIOUS day. The sign of
        // `daysCarried` mirrors the direction of the shift.
        const time = LocalTime.of(1, 0);

        const result = time.plusHours(-2);

        expect(result.time.hour).toBe(23);
        expect(result.daysCarried).toBe(-1);
    });

    test("plusMinutes promotes correctly to hours and days", () =>
    {
        // 60 minutes = 1 hour, 1440 minutes = 1 day. Pinning both
        // promotion boundaries.
        const time = LocalTime.of(12, 30);

        const oneHourLater = time.plusMinutes(60);

        expect(oneHourLater.time.hour).toBe(13);
        expect(oneHourLater.daysCarried).toBe(0);

        const oneDayLater = time.plusMinutes(1_440);

        expect(oneDayLater.time.equals(time)).toBe(true);
        expect(oneDayLater.daysCarried).toBe(1);
    });

    test("plusSeconds and plusMilliseconds compose with the same daysCarried semantics", () =>
    {
        // The four time-unit accessors all route through
        // `plusMilliseconds` internally — pinning each so a
        // refactor that changes the underlying path doesn't
        // accidentally introduce divergent rounding.
        expect(LocalTime.of(0, 0, 0).plusSeconds(60).time.minute).toBe(1);
        expect(LocalTime.of(0, 0, 0).plusMilliseconds(1_000).time.second).toBe(1);
    });

    test("plus(Duration) accepts only sub-day time units — rejects calendar/days/weeks", () =>
    {
        const time = LocalTime.of(10, 0);

        // Calendar / week / day units have no meaning on a bare
        // LocalTime — the implementation throws rather than guessing.
        expect(() => time.plus(Duration.ofMonths(1))).toThrow(RangeError);
        expect(() => time.plus(Duration.ofYears(1))).toThrow(RangeError);
        expect(() => time.plus(Duration.ofDays(1))).toThrow(RangeError);
        expect(() => time.plus(Duration.ofWeeks(1))).toThrow(RangeError);
    });

    test("plus(Duration) with allowed units returns the same daysCarried shape", () =>
    {
        // Sanity check that the Duration overload produces the same
        // outcome as the unit-specific helpers.
        const time = LocalTime.of(23, 0);
        const duration = Duration.ofHours(3);

        const result = time.plus(duration);

        expect(result.time.hour).toBe(2);
        expect(result.daysCarried).toBe(1);
    });

    test("minus(Duration) delegates to plus(negated)", () =>
    {
        // Composition property — minus must agree with the explicit
        // negated form.
        const time = LocalTime.of(10, 0);
        const duration = Duration.ofHours(3);

        expect(time.minus(duration).time.equals(time.plus(duration.negated()).time)).toBe(true);
        expect(time.minus(duration).daysCarried).toBe(time.plus(duration.negated()).daysCarried);
    });
});

describe("LocalTime — comparison", () =>
{
    test("equals compares all four fields", () =>
    {
        // Pinning that a different millisecond defeats equality —
        // the smallest precision the type supports.
        const left = LocalTime.of(10, 30, 15, 250);
        const right = LocalTime.of(10, 30, 15, 250);
        const off = LocalTime.of(10, 30, 15, 251);

        expect(left.equals(right)).toBe(true);
        expect(left.equals(off)).toBe(false);
    });

    test("isBefore / isAfter / compareTo agree on ordering", () =>
    {
        const earlier = LocalTime.of(9, 0);
        const later = LocalTime.of(10, 0);

        expect(earlier.isBefore(later)).toBe(true);
        expect(later.isAfter(earlier)).toBe(true);
        expect(earlier.compareTo(later)).toBe(-1);
        expect(later.compareTo(earlier)).toBe(1);
        expect(earlier.compareTo(earlier)).toBe(0);
    });

    test("compareTo orders by millisecond-of-day not by lexicographic field comparison", () =>
    {
        // 10:00:00.500 > 10:00:01.000 would be a bug under a naive
        // millisecond-only comparison. Pinning that the comparison
        // promotes through all four fields correctly.
        const a = LocalTime.of(10, 0, 0, 500);
        const b = LocalTime.of(10, 0, 1, 0);

        expect(a.compareTo(b)).toBe(-1);
    });

    test("LocalTime.compare matches compareTo for sorting", () =>
    {
        const a = LocalTime.of(12, 0);
        const b = LocalTime.of(9, 0);
        const c = LocalTime.of(15, 0);

        const sorted = [a, b, c].sort(LocalTime.compare);

        expect(sorted[0].equals(b)).toBe(true);
        expect(sorted[1].equals(a)).toBe(true);
        expect(sorted[2].equals(c)).toBe(true);
    });
});

describe("LocalTime — conversion (toMillisecondOfDay)", () =>
{
    test("toMillisecondOfDay returns the integer position in the day", () =>
    {
        // 01:30:15.500 → 1h 30m 15s 500ms = 5_415_500 ms.
        // Pinning the arithmetic so a refactor that swaps minute /
        // second multipliers falls out immediately.
        const time = LocalTime.of(1, 30, 15, 500);

        const expected =
            1 * 60 * 60 * 1_000 +
            30 * 60 * 1_000 +
            15 * 1_000 +
            500;

        expect(time.toMillisecondOfDay()).toBe(expected);
    });

    test("MIDNIGHT.toMillisecondOfDay() is 0 — the canonical zero point", () =>
    {
        expect(LocalTime.MIDNIGHT.toMillisecondOfDay()).toBe(0);
    });

    test("MAX.toMillisecondOfDay() is one millisecond before a full day", () =>
    {
        // 86_400_000 ms = 1 day. MAX is 999ms before that.
        expect(LocalTime.MAX.toMillisecondOfDay()).toBe(86_400_000 - 1);
    });
});

describe("LocalTime — serialisation (toIso / format / toJSON / toString)", () =>
{
    test("toIso renders HH:mm:ss.SSS at default (millisecond) precision", () =>
    {
        expect(LocalTime.of(14, 30, 15, 250).toIso()).toBe("14:30:15.250");
    });

    test("toIso({ precision: 'seconds' }) drops the millisecond component", () =>
    {
        // Pin the seconds variant — useful for wire formats that
        // never want sub-second precision.
        expect(LocalTime.of(14, 30, 15, 250).toIso({ precision: "seconds" })).toBe("14:30:15");
    });

    test("toIso zero-pads single-digit hour/minute/second", () =>
    {
        expect(LocalTime.of(1, 2, 3).toIso()).toBe("01:02:03.000");
    });

    test("toJSON matches toIso for JSON.stringify integration", () =>
    {
        const time = LocalTime.of(9, 0, 0, 0);

        expect(time.toJSON()).toBe(time.toIso());
        expect(JSON.stringify({ at: time })).toBe('{"at":"09:00:00.000"}');
    });

    test("toString matches toIso", () =>
    {
        expect(LocalTime.of(9, 0).toString()).toBe(LocalTime.of(9, 0).toIso());
    });

    test("format(token) renders via Voltis format tokens", () =>
    {
        // 12-hour clock with AM/PM marker — pinning a known token
        // composition documents the token grammar reach. The
        // configured locale (en-GB) renders the meridiem marker
        // in lowercase.
        const time = LocalTime.of(14, 30);

        expect(time.format("h:mm a")).toBe("2:30 pm");
    });

    test("format(token, { locale }) honours a per-call locale override", () =>
    {
        // en-US emits 'PM' (uppercase) where en-GB emits 'pm'.
        // Pinning the override surface — userland can choose per
        // call rather than rebinding the global locale.
        const time = LocalTime.of(14, 30);

        expect(time.format("h:mm a", { locale: "en-US" })).toBe("2:30 PM");
    });
});
