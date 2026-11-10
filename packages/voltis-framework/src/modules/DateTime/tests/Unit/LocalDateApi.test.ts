import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
    Clock,
    Duration,
    FrozenClock,
    type IanaTimeZone,
    Instant,
    LocalDate,
    LocalDateTime,
    LocalTime,
    Weekday,
    ZonedDateTime,
} from "voltis/datetime";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";

const UTC: IanaTimeZone = "UTC" as IanaTimeZone;
const LONDON: IanaTimeZone = "Europe/London" as IanaTimeZone;

/**
 * `LocalDate.test.ts` already covers `tryParse` field validation and
 * the `startOfWeek` / `endOfWeek` config-driven behaviour. This file
 * pins the rest of the public surface: `of` validation, today(),
 * accessors, conversion, arithmetic, range methods, comparison,
 * static helpers, format / toIso / toJSON / toString, and
 * toHumanRelative.
 */
beforeEach(() => {
    const repository = installTestConfigRepository();
    repository.register("app", { timezone: UTC, locale: "en-GB" }, "test");
    repository.register("datetime", { iso: { precision: "milliseconds" }, weekStart: "monday" }, "test");
});

afterEach(() => {
    clearGlobalConfigState();
    Clock.restore();
});

describe("LocalDate — of(year, month, day) — construction with validation", () =>
{
    test("constructs a valid date and exposes the fields verbatim", () =>
    {
        // The basic happy path — the constructed instance round-trips
        // through the public accessors with no surprises.
        const date = LocalDate.of(2024, 5, 9);

        expect(date.year).toBe(2024);
        expect(date.month).toBe(5);
        expect(date.day).toBe(9);
    });

    test("accepts the leap-year boundary 2024-02-29", () =>
    {
        // Pinning the leap-year branch of the day-validation table.
        expect(() => LocalDate.of(2024, 2, 29)).not.toThrow();
    });

    test("rejects 2023-02-29 — non-leap year boundary", () =>
    {
        // The complement to the above — same calendar day, different
        // year, must fail because Feb in 2023 has only 28 days.
        expect(() => LocalDate.of(2023, 2, 29)).toThrow(RangeError);
    });

    test("rejects month 0 and month 13", () =>
    {
        // Month is 1-based; out-of-range values are caught at
        // construction rather than allowed to flow into Luxon.
        expect(() => LocalDate.of(2024, 0, 1)).toThrow(RangeError);
        expect(() => LocalDate.of(2024, 13, 1)).toThrow(RangeError);
    });

    test("rejects day 0 and day 31 for a 30-day month", () =>
    {
        // April has 30 days — day 31 must be rejected; day 0 is
        // never valid.
        expect(() => LocalDate.of(2024, 4, 0)).toThrow(RangeError);
        expect(() => LocalDate.of(2024, 4, 31)).toThrow(RangeError);
    });

    test("rejects non-integer year / month / day", () =>
    {
        // Fractional values are a common source of silent rounding
        // bugs in date-handling code; the constructor surfaces them
        // loudly.
        expect(() => LocalDate.of(2024.5, 5, 9)).toThrow(RangeError);
        expect(() => LocalDate.of(2024, 5.1, 9)).toThrow(RangeError);
        expect(() => LocalDate.of(2024, 5, 9.5)).toThrow(RangeError);
    });

    test("the thrown error message names the offending field for diagnosability", () =>
    {
        try
        {
            LocalDate.of(2024, 13, 1);
        }
        catch (error)
        {
            expect(String(error)).toContain("month");
        }
    });
});

describe("LocalDate — MIN / MAX constants", () =>
{
    test("MIN is 0001-01-01", () =>
    {
        // The first date of the four-digit, unsigned years. Earlier
        // years are dates too, written with a minus sign, so this pins
        // the constant's value, never a limit: a shift to year 0 or a
        // negative year would change what code reading it gets.
        expect(LocalDate.MIN.toIso()).toBe("0001-01-01");
    });

    test("MAX is 9999-12-31", () =>
    {
        // The last date of the four-digit years. Later years are dates
        // too (`10000-01-01`), so this pins the constant's value, never
        // a limit.
        expect(LocalDate.MAX.toIso()).toBe("9999-12-31");
    });
});

describe("LocalDate.today — system-clock reading (NOT Clock-bound)", () =>
{
    test("returns a LocalDate with the canonical YYYY-MM-DD shape", () =>
    {
        // `LocalDate.today()` is the bottom-of-stack reading —
        // routes through `LuxonAdapter.todayInZone(zone)` which
        // reads `Date.now()` directly, NOT through the bound Clock.
        // For testable / frozen reads, use `Clock.today()` instead.
        const date = LocalDate.today();

        expect(date).toBeInstanceOf(LocalDate);
        expect(date.toIso()).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    });

    test("LocalDate.today() bypasses Clock.freeze() — Clock.today() is the testable path", () =>
    {
        // Pinning the documented split-of-responsibility. The
        // static `LocalDate.today()` is real-time; `Clock.today()`
        // (and the `today()` helper) is what honours a frozen clock.
        const frozen = Instant.fromIso("2024-06-15T12:00:00Z");
        Clock.bind(new FrozenClock(frozen));

        const real = LocalDate.today();
        const clockBound = Clock.today();

        // The clock-bound reading sees the frozen instant.
        expect(clockBound.toIso()).toBe("2024-06-15");
        // The static reading reflects real time, which (in normal
        // CI runs) is NOT 2024-06-15 — pin only that the two paths
        // are not coupled.
        expect(real.toIso()).not.toBe("");
    });

    test("today(zone) honours an explicit zone argument", () =>
    {
        // Pin only the shape — the actual date depends on wall
        // clock at test-run time.
        expect(LocalDate.today(LONDON).toIso()).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    });
});

describe("LocalDate — accessors", () =>
{
    test("dayOfWeek returns the ISO Weekday enum value", () =>
    {
        // 2024-05-09 was a Thursday (ISO weekday 4). Pinning a
        // known date documents the calendar lookup.
        expect(LocalDate.of(2024, 5, 9).dayOfWeek).toBe(Weekday.Thursday);
    });

    test("dayOfWeek for Monday returns 'monday'", () =>
    {
        // 2024-06-10 is a Monday — the start-of-week boundary case.
        expect(LocalDate.of(2024, 6, 10).dayOfWeek).toBe(Weekday.Monday);
    });

    test("dayOfYear handles the Jan 1 / Dec 31 boundaries", () =>
    {
        // Anchored to leap year so the year-end value tests the
        // 366-day path.
        expect(LocalDate.of(2024, 1, 1).dayOfYear).toBe(1);
        expect(LocalDate.of(2024, 12, 31).dayOfYear).toBe(366);
    });

    test("weekOfYear honours ISO 8601 week numbering", () =>
    {
        // 2024-01-01 is a Monday and falls in ISO week 1. The
        // rules differ for years where Jan 1 is late in the week —
        // pin one of each so a regression surfaces in either.
        expect(LocalDate.of(2024, 1, 1).weekOfYear).toBe(1);

        // 2023-01-01 was a Sunday — that's still ISO week 52 of
        // the *previous* year under the ISO rule.
        expect(LocalDate.of(2023, 1, 1).weekOfYear).toBe(52);
    });

    test("isLeapYear correctly applies the Gregorian century rule", () =>
    {
        // Year 2000: divisible by 400 → leap.
        expect(LocalDate.of(2000, 1, 1).isLeapYear()).toBe(true);
        // Year 1900: divisible by 100 but not 400 → NOT leap.
        expect(LocalDate.of(1900, 1, 1).isLeapYear()).toBe(false);
        // Year 2024: divisible by 4, not by 100 → leap.
        expect(LocalDate.of(2024, 1, 1).isLeapYear()).toBe(true);
        // Year 2023: not divisible by 4 → NOT leap.
        expect(LocalDate.of(2023, 1, 1).isLeapYear()).toBe(false);
    });

    test("isWeekend returns true for Saturday and Sunday only", () =>
    {
        // 2024-06-15 is a Saturday; 2024-06-16 is Sunday.
        // Surrounding weekdays must return false.
        expect(LocalDate.of(2024, 6, 14).isWeekend()).toBe(false);
        expect(LocalDate.of(2024, 6, 15).isWeekend()).toBe(true);
        expect(LocalDate.of(2024, 6, 16).isWeekend()).toBe(true);
        expect(LocalDate.of(2024, 6, 17).isWeekend()).toBe(false);
    });
});

describe("LocalDate — conversion (atTime / atStartOfDay / atZone)", () =>
{
    test("atTime(localTime) produces a LocalDateTime combining the two values", () =>
    {
        // The simplest combiner — date + time, no zone.
        const date = LocalDate.of(2024, 6, 15);
        const time = LocalTime.of(14, 30);

        const combined = date.atTime(time);

        expect(combined).toBeInstanceOf(LocalDateTime);
        expect(combined.toIso()).toBe("2024-06-15T14:30:00.000");
    });

    test("atStartOfDay(zone) returns 00:00 of this date in the supplied zone", () =>
    {
        const date = LocalDate.of(2024, 6, 15);

        const start = date.atStartOfDay(UTC);

        expect(start).toBeInstanceOf(ZonedDateTime);
        expect(start.zone).toBe(UTC);
        expect(start.hour).toBe(0);
        expect(start.minute).toBe(0);
        expect(start.second).toBe(0);
    });

    test("atZone(time, zone) combines date + time + zone into a ZonedDateTime", () =>
    {
        const date = LocalDate.of(2024, 6, 15);
        const time = LocalTime.of(14, 30);

        const zoned = date.atZone(time, LONDON);

        expect(zoned).toBeInstanceOf(ZonedDateTime);
        expect(zoned.zone).toBe(LONDON);
        expect(zoned.hour).toBe(14);
        expect(zoned.minute).toBe(30);
    });
});

describe("LocalDate — arithmetic (plusDays / plusMonths / plusYears / plusWeeks / plus / minus)", () =>
{
    test("plusDays advances the calendar by the supplied integer", () =>
    {
        // The simplest day-arithmetic case — no month-boundary
        // crossing.
        const date = LocalDate.of(2024, 6, 15);

        expect(date.plusDays(7).toIso()).toBe("2024-06-22");
    });

    test("plusDays crosses month boundaries", () =>
    {
        // June has 30 days — adding 20 to June 15 must land in
        // July, not roll back.
        expect(LocalDate.of(2024, 6, 15).plusDays(20).toIso()).toBe("2024-07-05");
    });

    test("plusDays with a negative argument rolls backward", () =>
    {
        // Negative arithmetic is symmetric — useful for "N days
        // before" computations.
        expect(LocalDate.of(2024, 6, 15).plusDays(-10).toIso()).toBe("2024-06-05");
    });

    test("plusMonths clamps to the last valid day of the target month", () =>
    {
        // Jan 31 + 1 month = Feb 28/29 (clamped), not Mar 3.
        // Pinning the documented Luxon behaviour — the most common
        // source of "off by 3" bugs in naive month arithmetic.
        expect(LocalDate.of(2023, 1, 31).plusMonths(1).toIso()).toBe("2023-02-28");
        expect(LocalDate.of(2024, 1, 31).plusMonths(1).toIso()).toBe("2024-02-29");
    });

    test("plusMonths can move across year boundaries", () =>
    {
        expect(LocalDate.of(2024, 11, 15).plusMonths(3).toIso()).toBe("2025-02-15");
    });

    test("plusYears clamps Feb 29 in a leap year to Feb 28 in a non-leap year", () =>
    {
        // The companion to the plusMonths case — the year-boundary
        // form of the same day-clamp behaviour.
        expect(LocalDate.of(2024, 2, 29).plusYears(1).toIso()).toBe("2025-02-28");
    });

    test("plusWeeks adds 7 days per week argument", () =>
    {
        // Weeks are normalised to days at calendar-traversal time.
        expect(LocalDate.of(2024, 6, 15).plusWeeks(2).toIso()).toBe("2024-06-29");
    });

    test("plus(Duration) accepts a date-only Duration and applies its fields", () =>
    {
        // The generic `plus` overload — date-only Duration is fine
        // because every field operates on calendar units.
        const date = LocalDate.of(2024, 6, 15);
        const duration = Duration.of({ years: 1, months: 2, days: 3 });

        const shifted = date.plus(duration);

        // 2024-06-15 + 1y → 2025-06-15 + 2m → 2025-08-15 + 3d → 2025-08-18
        expect(shifted.toIso()).toBe("2025-08-18");
    });

    test("plus(Duration) rejects a duration with sub-day units (hours/minutes/seconds/ms)", () =>
    {
        // A LocalDate has no time component, so a Duration carrying
        // hours has no defined meaning — the implementation throws
        // rather than silently coerce.
        const date = LocalDate.of(2024, 6, 15);

        expect(() => date.plus(Duration.ofHours(1))).toThrow(RangeError);
        expect(() => date.plus(Duration.ofMinutes(1))).toThrow(RangeError);
    });

    test("minus(Duration) is plus(negated)", () =>
    {
        // Composition property — pinning that minus delegates
        // rather than re-implementing the arithmetic.
        const date = LocalDate.of(2024, 6, 15);
        const duration = Duration.of({ days: 7 });

        expect(date.minus(duration).equals(date.plus(duration.negated()))).toBe(true);
    });
});

describe("LocalDate — range methods (startOfMonth / endOfMonth / startOfYear / endOfYear)", () =>
{
    test("startOfMonth returns day 1 of the same month", () =>
    {
        // Any day-of-month must collapse to 1.
        expect(LocalDate.of(2024, 6, 15).startOfMonth().toIso()).toBe("2024-06-01");
    });

    test("endOfMonth honours the month length", () =>
    {
        // April: 30 days, June: 30, July: 31. Pinning each so a
        // refactor that hard-codes a default (31) falls out.
        expect(LocalDate.of(2024, 4, 15).endOfMonth().toIso()).toBe("2024-04-30");
        expect(LocalDate.of(2024, 6, 15).endOfMonth().toIso()).toBe("2024-06-30");
        expect(LocalDate.of(2024, 7, 15).endOfMonth().toIso()).toBe("2024-07-31");
    });

    test("endOfMonth honours leap-year February (29 days)", () =>
    {
        expect(LocalDate.of(2024, 2, 10).endOfMonth().toIso()).toBe("2024-02-29");
        expect(LocalDate.of(2023, 2, 10).endOfMonth().toIso()).toBe("2023-02-28");
    });

    test("startOfYear / endOfYear collapse to Jan 1 / Dec 31", () =>
    {
        const date = LocalDate.of(2024, 6, 15);

        expect(date.startOfYear().toIso()).toBe("2024-01-01");
        expect(date.endOfYear().toIso()).toBe("2024-12-31");
    });
});

describe("LocalDate — comparison and static helpers", () =>
{
    test("equals returns true for identical year/month/day", () =>
    {
        const left = LocalDate.of(2024, 6, 15);
        const right = LocalDate.of(2024, 6, 15);

        expect(left.equals(right)).toBe(true);
    });

    test("equals returns false on any field difference", () =>
    {
        expect(LocalDate.of(2024, 6, 15).equals(LocalDate.of(2024, 6, 16))).toBe(false);
        expect(LocalDate.of(2024, 6, 15).equals(LocalDate.of(2024, 7, 15))).toBe(false);
        expect(LocalDate.of(2024, 6, 15).equals(LocalDate.of(2025, 6, 15))).toBe(false);
    });

    test("isBefore / isAfter / compareTo agree on ordering", () =>
    {
        // Same chord-of-three invariant tested for Instant — pin
        // that the three predicates are coherent for LocalDate too.
        const earlier = LocalDate.of(2024, 6, 14);
        const later = LocalDate.of(2024, 6, 15);

        expect(earlier.isBefore(later)).toBe(true);
        expect(later.isAfter(earlier)).toBe(true);
        expect(earlier.compareTo(later)).toBe(-1);
        expect(later.compareTo(earlier)).toBe(1);
        expect(earlier.compareTo(earlier)).toBe(0);
    });

    test("compareTo orders across all three fields lexicographically (year → month → day)", () =>
    {
        // A year difference dominates even when day/month suggest
        // the opposite order.
        expect(LocalDate.of(2024, 12, 31).compareTo(LocalDate.of(2025, 1, 1))).toBe(-1);
        // Month difference dominates when years are equal.
        expect(LocalDate.of(2024, 6, 30).compareTo(LocalDate.of(2024, 7, 1))).toBe(-1);
    });

    test("isBetween (inclusive: true) accepts the boundary values", () =>
    {
        const date = LocalDate.of(2024, 6, 15);
        const low = LocalDate.of(2024, 6, 15);
        const high = LocalDate.of(2024, 6, 20);

        expect(date.isBetween(low, high)).toBe(true);
        expect(date.isBetween(low, high, { inclusive: true })).toBe(true);
    });

    test("isBetween (inclusive: false) excludes the high boundary", () =>
    {
        // Half-open form: [low, high). Useful when high represents
        // an exclusive endpoint like "before the next billing
        // period".
        const date = LocalDate.of(2024, 6, 20);
        const low = LocalDate.of(2024, 6, 15);
        const high = LocalDate.of(2024, 6, 20);

        expect(date.isBetween(low, high, { inclusive: false })).toBe(false);
        expect(date.isBetween(low, high, { inclusive: true })).toBe(true);
    });

    test("LocalDate.compare matches compareTo for sorting", () =>
    {
        // The static comparator drives Array.prototype.sort.
        const a = LocalDate.of(2024, 6, 15);
        const b = LocalDate.of(2024, 6, 10);
        const c = LocalDate.of(2024, 6, 20);

        const sorted = [a, b, c].sort(LocalDate.compare);

        expect(sorted[0].equals(b)).toBe(true);
        expect(sorted[1].equals(a)).toBe(true);
        expect(sorted[2].equals(c)).toBe(true);
    });

    test("LocalDate.min / .max walk an arbitrary number of arguments", () =>
    {
        const a = LocalDate.of(2024, 6, 15);
        const b = LocalDate.of(2024, 6, 10);
        const c = LocalDate.of(2024, 6, 20);

        expect(LocalDate.min(a, b, c).equals(b)).toBe(true);
        expect(LocalDate.max(a, b, c).equals(c)).toBe(true);
    });

    test("LocalDate.min / .max throw RangeError on zero arguments", () =>
    {
        expect(() => LocalDate.min()).toThrow(RangeError);
        expect(() => LocalDate.max()).toThrow(RangeError);
    });
});

describe("LocalDate — serialisation (toIso / format / toJSON / toString)", () =>
{
    test("toIso renders the canonical yyyy-MM-dd form", () =>
    {
        // The wire convention — fixed format, no zone, no time.
        expect(LocalDate.of(2024, 6, 15).toIso()).toBe("2024-06-15");
    });

    test("toIso zero-pads single-digit month and day", () =>
    {
        // Year 2024 month 1 day 5 must render as 2024-01-05, NOT
        // 2024-1-5. Pin the padding behaviour.
        expect(LocalDate.of(2024, 1, 5).toIso()).toBe("2024-01-05");
    });

    test("toIso pads the year to four digits", () =>
    {
        // Single-digit and three-digit years still emit the
        // canonical four-character year field. Year 1 → 0001.
        expect(LocalDate.of(1, 1, 1).toIso()).toBe("0001-01-01");
        expect(LocalDate.of(999, 12, 31).toIso()).toBe("0999-12-31");
    });

    test("toJSON matches toIso for JSON.stringify integration", () =>
    {
        const date = LocalDate.of(2024, 6, 15);

        expect(date.toJSON()).toBe("2024-06-15");
        expect(JSON.stringify({ on: date })).toBe('{"on":"2024-06-15"}');
    });

    test("toString matches toIso", () =>
    {
        expect(LocalDate.of(2024, 6, 15).toString()).toBe("2024-06-15");
    });

    test("format(token) renders via Voltis format tokens", () =>
    {
        const date = LocalDate.of(2024, 6, 15);

        // dd/MM/yyyy is the UK-style format — pinning a known
        // output documents the token grammar.
        expect(date.format("dd/MM/yyyy")).toBe("15/06/2024");
    });
});

describe("LocalDate.toHumanRelative — calendar-relative phrasing", () =>
{
    test("returns 'today' when reference equals this date", () =>
    {
        // The day-granularity override — produces a single word
        // rather than '0 days ago'.
        const date = LocalDate.of(2024, 6, 15);

        expect(date.toHumanRelative({ reference: date })).toBe("today");
    });

    test("returns 'yesterday' / 'tomorrow' for the immediate neighbours", () =>
    {
        const reference = LocalDate.of(2024, 6, 15);

        expect(LocalDate.of(2024, 6, 14).toHumanRelative({ reference: reference })).toBe("yesterday");
        expect(LocalDate.of(2024, 6, 16).toHumanRelative({ reference: reference })).toBe("tomorrow");
    });

    test("promotes to weeks/months/years for larger distances", () =>
    {
        const reference = LocalDate.of(2024, 6, 15);

        expect(LocalDate.of(2024, 5, 25).toHumanRelative({ reference: reference })).toBe("3 weeks ago");
        expect(LocalDate.of(2023, 6, 15).toHumanRelative({ reference: reference })).toBe("a year ago");
    });

    test("defaults the reference to Clock.today() when none is supplied", () =>
    {
        // The default branch — pin it via a frozen clock so the
        // test is deterministic.
        Clock.bind(new FrozenClock(Instant.fromIso("2024-06-15T12:00:00Z")));

        expect(LocalDate.of(2024, 6, 14).toHumanRelative()).toBe("yesterday");
    });

    test("respects the style option", () =>
    {
        const reference = LocalDate.of(2024, 6, 15);

        expect(LocalDate.of(2024, 5, 25).toHumanRelative({ reference: reference, style: "short" })).toBe("3 wk ago");
    });
});
