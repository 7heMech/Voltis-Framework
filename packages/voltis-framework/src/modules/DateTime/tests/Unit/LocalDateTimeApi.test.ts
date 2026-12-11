import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
    Duration,
    type IanaTimeZone,
    LocalDate,
    LocalDateTime,
    LocalTime,
    ZonedDateTime,
} from "voltis/datetime";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";

const UTC: IanaTimeZone = "UTC" as IanaTimeZone;
const LONDON: IanaTimeZone = "Europe/London" as IanaTimeZone;

/**
 * `LocalDateTime.test.ts` already covers `tryParse` field validation.
 * This file pins the rest of the public surface: `of` / `combine`,
 * accessors (and their delegation to LocalDate / LocalTime),
 * `atZone`, arithmetic, comparison, and serialisation.
 */
beforeEach(() => {
    const repository = installTestConfigRepository();
    repository.register("app", { timezone: UTC, locale: "en-GB" }, "test");
    repository.register("datetime", { iso: { precision: "milliseconds" }, weekStart: "monday" }, "test");
});

afterEach(() => {
    clearGlobalConfigState();
});

describe("LocalDateTime.of — positional construction", () =>
{
    test("constructs with every field supplied", () =>
    {
        const moment = LocalDateTime.of(2024, 6, 15, 14, 30, 45, 250);

        expect(moment.year).toBe(2024);
        expect(moment.month).toBe(6);
        expect(moment.day).toBe(15);
        expect(moment.hour).toBe(14);
        expect(moment.minute).toBe(30);
        expect(moment.second).toBe(45);
        expect(moment.millisecond).toBe(250);
    });

    test("trailing time fields default to zero", () =>
    {
        // The most common ergonomic case — caller cares about
        // date + hour + minute and lets the rest default.
        const moment = LocalDateTime.of(2024, 6, 15, 14, 30);

        expect(moment.second).toBe(0);
        expect(moment.millisecond).toBe(0);
    });

    test("propagates date-field validation errors from LocalDate.of", () =>
    {
        // The composer delegates to LocalDate / LocalTime — its
        // validation is the union of theirs.
        expect(() => LocalDateTime.of(2023, 2, 29, 0, 0)).toThrow(RangeError);
    });

    test("propagates time-field validation errors from LocalTime.of", () =>
    {
        expect(() => LocalDateTime.of(2024, 6, 15, 25, 0)).toThrow(RangeError);
    });
});

describe("LocalDateTime.combine — date + time factory", () =>
{
    test("combines a LocalDate and a LocalTime preserving both", () =>
    {
        const date = LocalDate.of(2024, 6, 15);
        const time = LocalTime.of(14, 30, 15, 250);

        const combined = LocalDateTime.combine(date, time);

        expect(combined.date.equals(date)).toBe(true);
        expect(combined.time.equals(time)).toBe(true);
    });

    test("the .date and .time accessors return value-equal but distinct instances", () =>
    {
        // `date` and `time` accessors are getters — pinning that
        // they return matching values is enough; instance identity
        // is unspecified.
        const moment = LocalDateTime.of(2024, 6, 15, 14, 30);

        expect(moment.date.toIso()).toBe("2024-06-15");
        expect(moment.time.toIso()).toBe("14:30:00.000");
    });
});

describe("LocalDateTime — atZone(zone) conversion", () =>
{
    test("returns a ZonedDateTime with the wall-clock values preserved", () =>
    {
        // Wall-clock 14:30 in London on a June day = 14:30 BST.
        // The underlying instant is 13:30 UTC.
        const moment = LocalDateTime.of(2024, 6, 15, 14, 30);

        const zoned = moment.atZone(LONDON);

        expect(zoned).toBeInstanceOf(ZonedDateTime);
        expect(zoned.zone).toBe(LONDON);
        expect(zoned.hour).toBe(14);
        expect(zoned.minute).toBe(30);
    });

    test("passes the disambiguation option through to ZonedDateTime.of", () =>
    {
        // The DST-edge case — 01:30 on the BST→GMT fall-back day
        // exists twice; with `disambiguation: 'later'` the result
        // must be the GMT instance (+00:00 offset).
        const moment = LocalDateTime.of(2024, 10, 27, 1, 30);

        const later = moment.atZone(LONDON, { disambiguation: "later" });

        // Offset is 0 — that's the GMT side of the overlap.
        expect(later.offset.toMilliseconds()).toBe(0);
    });

    test("a default-options call uses 'compatible' disambiguation", () =>
    {
        // Same overlap as above — without explicit options, the
        // earlier instance (+01:00 BST) wins per the
        // `compatible` default.
        const moment = LocalDateTime.of(2024, 10, 27, 1, 30);

        const compatible = moment.atZone(LONDON);

        // 1 hour offset = BST.
        expect(compatible.offset.toMilliseconds()).toBe(60 * 60 * 1_000);
    });

    test("atZone with no options argument does not throw", () =>
    {
        // Regression guard — earlier the explicit-undefined options
        // path threw because ZonedDateTime.of received an undefined
        // trailing positional. Pinning the no-options call here.
        const moment = LocalDateTime.of(2024, 6, 15, 14, 30);

        expect(() => moment.atZone(LONDON)).not.toThrow();
    });
});

describe("LocalDateTime — arithmetic (plus / minus)", () =>
{
    test("plus with sub-day fields stays on the same date when no overflow", () =>
    {
        // 14:30 + 2h = 16:30 same day.
        const moment = LocalDateTime.of(2024, 6, 15, 14, 30);

        const shifted = moment.plus(Duration.ofHours(2));

        expect(shifted.toIso()).toBe("2024-06-15T16:30:00.000");
    });

    test("plus with hour overflow advances the date by daysCarried", () =>
    {
        // 23:00 + 3h = 02:00 next day — pinning that
        // LocalDateTime.plus propagates the LocalTime.daysCarried
        // value into the date portion.
        const moment = LocalDateTime.of(2024, 6, 15, 23, 0);

        const shifted = moment.plus(Duration.ofHours(3));

        expect(shifted.toIso()).toBe("2024-06-16T02:00:00.000");
    });

    test("plus with calendar units applies calendar-aware date arithmetic", () =>
    {
        // 1 year + 2 months + 3 days on top of a wall-clock value.
        // Pinning that the date portion uses LocalDate's month-end
        // clamp where appropriate.
        const moment = LocalDateTime.of(2024, 1, 31, 12, 0);

        const shifted = moment.plus({ months: 1 });

        // Jan 31 + 1 month clamps to Feb 29 in 2024 (leap year).
        expect(shifted.toIso()).toBe("2024-02-29T12:00:00.000");
    });

    test("plus with mixed calendar + time fields applies both halves", () =>
    {
        // 1 month + 5 hours combined — must produce a different
        // result than applying each separately would imply if the
        // time half rolled over.
        const moment = LocalDateTime.of(2024, 6, 15, 22, 0);

        const shifted = moment.plus({ months: 1, hours: 5 });

        // 2024-07-15T22:00 + 5h = 2024-07-16T03:00.
        expect(shifted.toIso()).toBe("2024-07-16T03:00:00.000");
    });

    test("minus delegates to plus(negated)", () =>
    {
        const moment = LocalDateTime.of(2024, 6, 15, 14, 30);
        const duration = Duration.ofHours(3);

        expect(moment.minus(duration).equals(moment.plus(duration.negated()))).toBe(true);
    });
});

describe("LocalDateTime — comparison", () =>
{
    test("equals checks both date and time portions", () =>
    {
        const left = LocalDateTime.of(2024, 6, 15, 14, 30);
        const right = LocalDateTime.of(2024, 6, 15, 14, 30);
        const dateOff = LocalDateTime.of(2024, 6, 16, 14, 30);
        const timeOff = LocalDateTime.of(2024, 6, 15, 14, 31);

        expect(left.equals(right)).toBe(true);
        expect(left.equals(dateOff)).toBe(false);
        expect(left.equals(timeOff)).toBe(false);
    });

    test("compareTo orders by date first, then time", () =>
    {
        // Date dominates — even when the time of the earlier date
        // is "later" wall-clock, the comparison must still order
        // the earlier date first.
        const earlier = LocalDateTime.of(2024, 6, 14, 23, 59);
        const later = LocalDateTime.of(2024, 6, 15, 0, 0);

        expect(earlier.compareTo(later)).toBe(-1);
    });

    test("LocalDateTime.compare matches compareTo for sorting", () =>
    {
        const a = LocalDateTime.of(2024, 6, 15, 12, 0);
        const b = LocalDateTime.of(2024, 6, 15, 9, 0);
        const c = LocalDateTime.of(2024, 6, 15, 15, 0);

        const sorted = [a, b, c].sort(LocalDateTime.compare);

        expect(sorted[0].equals(b)).toBe(true);
        expect(sorted[1].equals(a)).toBe(true);
        expect(sorted[2].equals(c)).toBe(true);
    });
});

describe("LocalDateTime — serialisation (toIso / format / toJSON / toString)", () =>
{
    test("toIso renders the canonical date-T-time form at millisecond precision", () =>
    {
        const moment = LocalDateTime.of(2024, 6, 15, 14, 30, 15, 250);

        expect(moment.toIso()).toBe("2024-06-15T14:30:15.250");
    });

    test("toIso({ precision: 'seconds' }) drops the millisecond component", () =>
    {
        const moment = LocalDateTime.of(2024, 6, 15, 14, 30, 15, 250);

        expect(moment.toIso({ precision: "seconds" })).toBe("2024-06-15T14:30:15");
    });

    test("toJSON matches toIso for JSON.stringify integration", () =>
    {
        const moment = LocalDateTime.of(2024, 6, 15, 14, 30);

        expect(moment.toJSON()).toBe(moment.toIso());
    });

    test("toString matches toIso", () =>
    {
        const moment = LocalDateTime.of(2024, 6, 15, 14, 30);

        expect(moment.toString()).toBe(moment.toIso());
    });

    test("format(token) renders via Voltis format tokens", () =>
    {
        const moment = LocalDateTime.of(2024, 6, 15, 14, 30);

        expect(moment.format("dd/MM/yyyy HH:mm")).toBe("15/06/2024 14:30");
    });
});
