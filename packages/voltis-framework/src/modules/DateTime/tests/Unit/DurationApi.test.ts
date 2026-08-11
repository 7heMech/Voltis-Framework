import { describe, expect, test } from "bun:test";

import { Duration, Instant } from "voltis/datetime";
import { UnsupportedDurationUnitError } from "@voltis/modules/DateTime/Errors/UnsupportedDurationUnitError";

/**
 * `Duration.test.ts` already covers ISO 8601 parsing edge cases
 * (the §4.4.3 structural rules, week designator mutual exclusion,
 * bare 'PT' rejection). This file pins the rest of the public
 * surface: factories, accessors, arithmetic, conversion, predicates,
 * comparison, and serialisation.
 */
describe("Duration — factory functions", () =>
{
    test("Duration.ZERO is the additive identity (all fields zero)", () =>
    {
        // The canonical empty duration; used as a fold seed in code
        // that accumulates without an obvious starting value.
        expect(Duration.ZERO.isZero()).toBe(true);
        expect(Duration.ZERO.years).toBe(0);
        expect(Duration.ZERO.milliseconds).toBe(0);
    });

    test("Duration.of populates only the supplied fields, defaulting missing ones to zero", () =>
    {
        // The `of` factory takes a partial DurationFields bag. Fields
        // omitted from the input must be zero on the resulting
        // duration — pinning the default so a caller passing
        // `{ days: 5 }` doesn't inherit ambient values from
        // somewhere else.
        const fiveDays = Duration.of({ days: 5 });

        expect(fiveDays.days).toBe(5);
        expect(fiveDays.years).toBe(0);
        expect(fiveDays.months).toBe(0);
        expect(fiveDays.hours).toBe(0);
        expect(fiveDays.milliseconds).toBe(0);
    });

    test("Duration.ofMilliseconds populates only the millisecond field", () =>
    {
        const duration = Duration.ofMilliseconds(1_500);

        expect(duration.milliseconds).toBe(1_500);
        expect(duration.seconds).toBe(0);
    });

    test("Duration.ofSeconds populates only the seconds field — no auto-normalisation to milliseconds", () =>
    {
        // Pinning that the factory stores its argument verbatim
        // rather than expanding it (no `ofSeconds(90)` → `{minutes:1,
        // seconds:30}`). Normalisation would break ISO round-trip.
        const duration = Duration.ofSeconds(90);

        expect(duration.seconds).toBe(90);
        expect(duration.minutes).toBe(0);
    });

    test("Duration.ofMinutes / .ofHours / .ofDays each store their argument verbatim", () =>
    {
        expect(Duration.ofMinutes(45).minutes).toBe(45);
        expect(Duration.ofHours(3).hours).toBe(3);
        expect(Duration.ofDays(7).days).toBe(7);
    });

    test("Duration.ofWeeks populates the weeks field — distinct from 7 days", () =>
    {
        // The week designator is structurally distinct in ISO 8601
        // (P1W vs P7D), so the factory must produce different
        // `Duration` shapes for the two — even though their totals
        // are equal.
        const oneWeek = Duration.ofWeeks(1);
        const sevenDays = Duration.ofDays(7);

        expect(oneWeek.weeks).toBe(1);
        expect(oneWeek.days).toBe(0);
        expect(sevenDays.days).toBe(7);
        expect(sevenDays.weeks).toBe(0);
        expect(oneWeek.equals(sevenDays)).toBe(false);
    });

    test("Duration.ofMonths / .ofYears store calendar units (which fail hasCalendarUnits check)", () =>
    {
        const oneMonth = Duration.ofMonths(1);
        const oneYear = Duration.ofYears(1);

        expect(oneMonth.months).toBe(1);
        expect(oneMonth.hasCalendarUnits()).toBe(true);
        expect(oneYear.years).toBe(1);
        expect(oneYear.hasCalendarUnits()).toBe(true);
    });

    test("factories accept negative values without normalising the sign", () =>
    {
        // The duration retains its sign through arithmetic; a
        // negative seed is legitimate (e.g. "5 minutes earlier").
        const negative = Duration.ofMinutes(-5);

        expect(negative.minutes).toBe(-5);
        expect(negative.isNegative()).toBe(true);
    });
});

describe("Duration.between — wall-clock distance between two instants", () =>
{
    test("returns a duration carrying the elapsed milliseconds", () =>
    {
        // The simplest case — 2 hours apart, integer epoch math.
        const start = Instant.fromIso("2024-06-15T10:00:00Z");
        const end = Instant.fromIso("2024-06-15T12:00:00Z");

        const elapsed = Duration.between(start, end);

        expect(elapsed.toMilliseconds()).toBe(2 * 60 * 60 * 1_000);
        // No calendar units — between() can't synthesise them since
        // it lacks zone context.
        expect(elapsed.hasCalendarUnits()).toBe(false);
    });

    test("returns a negative duration when end < start", () =>
    {
        // The sign reflects the order of arguments. Useful for
        // computing "this is 3 hours behind that reference" style
        // values without flipping the call site.
        const start = Instant.fromIso("2024-06-15T12:00:00Z");
        const end = Instant.fromIso("2024-06-15T10:00:00Z");

        expect(Duration.between(start, end).isNegative()).toBe(true);
    });

    test("returns ZERO when start equals end", () =>
    {
        const moment = Instant.fromIso("2024-06-15T12:00:00Z");

        expect(Duration.between(moment, moment).isZero()).toBe(true);
    });

    test("between() never produces year or month components", () =>
    {
        // Two instants have no calendar context, so the result MUST
        // be fixed-length-only. Pinning this prevents a future
        // optimisation from quietly "promoting" large distances into
        // years/months.
        const start = Instant.fromIso("2020-01-01T00:00:00Z");
        const end = Instant.fromIso("2024-12-31T23:59:59Z");

        const elapsed = Duration.between(start, end);

        expect(elapsed.years).toBe(0);
        expect(elapsed.months).toBe(0);
    });
});

describe("Duration — accessors and toFields", () =>
{
    test("each field accessor returns the underlying numeric value", () =>
    {
        const mixed = Duration.of({
            years: 1,
            months: 2,
            weeks: 3,
            days: 4,
            hours: 5,
            minutes: 6,
            seconds: 7,
            milliseconds: 8,
        });

        expect(mixed.years).toBe(1);
        expect(mixed.months).toBe(2);
        expect(mixed.weeks).toBe(3);
        expect(mixed.days).toBe(4);
        expect(mixed.hours).toBe(5);
        expect(mixed.minutes).toBe(6);
        expect(mixed.seconds).toBe(7);
        expect(mixed.milliseconds).toBe(8);
    });

    test("toFields() returns a fresh mutable copy — mutating it does not affect the duration", () =>
    {
        // Documented contract: `toFields` is a caller-owned snapshot, not a
        // view — the return type (`DurationFieldsSnapshot`) makes the write
        // below an ordinary, sanctioned edit rather than a type violation.
        const duration = Duration.of({ days: 5 });
        const snapshot = duration.toFields();

        snapshot.days = 99;

        // The write lands on the snapshot; the original is unchanged.
        expect(snapshot.days).toBe(99);
        expect(duration.days).toBe(5);
    });
});

describe("Duration — arithmetic (plus / minus / negated / abs / multipliedBy / dividedBy)", () =>
{
    test("plus(other) adds fields component-wise", () =>
    {
        // Field-wise addition — no normalisation. Two day-only
        // durations sum to a day-only duration.
        const fiveDays = Duration.ofDays(5);
        const threeDays = Duration.ofDays(3);

        expect(fiveDays.plus(threeDays).days).toBe(8);
    });

    test("plus() preserves both calendar and fixed-length components in the result", () =>
    {
        // The arithmetic is field-wise, so a calendar-bearing
        // duration plus a fixed-length one yields a hybrid that
        // still has both halves.
        const oneMonth = Duration.ofMonths(1);
        const oneHour = Duration.ofHours(1);

        const sum = oneMonth.plus(oneHour);

        expect(sum.months).toBe(1);
        expect(sum.hours).toBe(1);
        expect(sum.hasCalendarUnits()).toBe(true);
    });

    test("minus(other) subtracts fields component-wise", () =>
    {
        const fiveDays = Duration.ofDays(5);
        const twoDays = Duration.ofDays(2);

        expect(fiveDays.minus(twoDays).days).toBe(3);
    });

    test("negated() flips the sign of every field", () =>
    {
        // Useful for "shift backward by this duration" without
        // having to reconstruct it negative-first.
        const original = Duration.of({ days: 5, hours: 3 });
        const flipped = original.negated();

        expect(flipped.days).toBe(-5);
        expect(flipped.hours).toBe(-3);
    });

    test("abs() returns the duration unchanged when already positive (instance identity)", () =>
    {
        // Optimisation pin: `abs` returns `this` when no flip is
        // needed. Catches a regression that allocates a fresh
        // Duration on the no-op path.
        const positive = Duration.ofHours(5);

        expect(positive.abs()).toBe(positive);
    });

    test("abs() flips the sign on negative durations", () =>
    {
        const negative = Duration.ofHours(-5);

        expect(negative.abs().hours).toBe(5);
    });

    test("multipliedBy(scalar) scales every field uniformly", () =>
    {
        const original = Duration.of({ days: 2, hours: 3 });

        const scaled = original.multipliedBy(4);

        expect(scaled.days).toBe(8);
        expect(scaled.hours).toBe(12);
    });

    test("multipliedBy(0) collapses to a zero duration", () =>
    {
        const original = Duration.of({ days: 2, hours: 3 });

        expect(original.multipliedBy(0).isZero()).toBe(true);
    });

    test("multipliedBy supports fractional scalars (without normalising the result)", () =>
    {
        // 1 hour × 0.5 = 0.5 hours. The field is stored as-is —
        // no auto-rebalancing into minutes.
        const halfHour = Duration.ofHours(1).multipliedBy(0.5);

        expect(halfHour.hours).toBe(0.5);
    });

    test("dividedBy(scalar) is the inverse of multipliedBy", () =>
    {
        const original = Duration.of({ hours: 6 });
        const halved = original.dividedBy(2);

        expect(halved.hours).toBe(3);
    });

    test("dividedBy(0) throws RangeError — never silently produces Infinity", () =>
    {
        // Floating-point divide by zero would otherwise leak
        // `Infinity` into the field set; the explicit guard surfaces
        // the programmer error.
        const duration = Duration.ofHours(5);

        expect(() => duration.dividedBy(0)).toThrow(RangeError);
    });
});

describe("Duration — conversion (toMilliseconds / toSeconds / total)", () =>
{
    test("toMilliseconds() returns the sum of all fixed-length components", () =>
    {
        // 1 day + 2 hours + 30 minutes + 15 seconds + 500 ms
        const duration = Duration.of({ days: 1, hours: 2, minutes: 30, seconds: 15, milliseconds: 500 });

        const expectedMilliseconds =
            1 * 24 * 60 * 60 * 1_000 +
            2 * 60 * 60 * 1_000 +
            30 * 60 * 1_000 +
            15 * 1_000 +
            500;

        expect(duration.toMilliseconds()).toBe(expectedMilliseconds);
    });

    test("toMilliseconds() includes the week component as 7 days", () =>
    {
        // Weeks normalise to days at conversion time even though
        // they're stored distinctly. This is the standard ISO 8601
        // semantic.
        expect(Duration.ofWeeks(1).toMilliseconds()).toBe(7 * 24 * 60 * 60 * 1_000);
    });

    test("toMilliseconds() throws UnsupportedDurationUnitError on year-bearing duration", () =>
    {
        // Years have no fixed length without a reference instant.
        const duration = Duration.ofYears(1);

        expect(() => duration.toMilliseconds()).toThrow(UnsupportedDurationUnitError);
    });

    test("toMilliseconds() throws on month-bearing duration", () =>
    {
        const duration = Duration.ofMonths(1);

        expect(() => duration.toMilliseconds()).toThrow(UnsupportedDurationUnitError);
    });

    test("toMilliseconds() throws on mixed year+hour duration (calendar-bearing wins)", () =>
    {
        // The throw is unconditional once a calendar component is
        // present, even if the rest of the duration is fixed-length.
        const duration = Duration.of({ years: 1, hours: 2 });

        expect(() => duration.toMilliseconds()).toThrow(UnsupportedDurationUnitError);
    });

    test("toSeconds() is toMilliseconds() / 1000 for fixed-length durations", () =>
    {
        const duration = Duration.of({ minutes: 2, seconds: 30 });

        expect(duration.toSeconds()).toBe(150);
    });

    test("toSeconds() also throws on calendar-bearing durations", () =>
    {
        expect(() => Duration.ofMonths(1).toSeconds()).toThrow(UnsupportedDurationUnitError);
    });

    test("total(unit) is a lossy conversion that ALSO accepts calendar-bearing durations", () =>
    {
        // The whole point of `total` — accept any duration and
        // produce a single-unit answer, using fixed-length
        // approximations for calendar fields.
        const oneMonth = Duration.ofMonths(1);

        // Approx 30.44 days per month.
        expect(oneMonth.total("days")).toBeCloseTo(30.4375, 2);
    });

    test("total('milliseconds') matches toMilliseconds() for fixed-length durations", () =>
    {
        const fixedLength = Duration.of({ hours: 1, minutes: 30 });

        expect(fixedLength.total("milliseconds")).toBe(fixedLength.toMilliseconds());
    });

    test("total accepts every documented unit", () =>
    {
        // Walk the full DurationUnit enum so a future addition that
        // forgets a case falls out loudly.
        const oneHour = Duration.ofHours(1);

        expect(oneHour.total("milliseconds")).toBe(3_600_000);
        expect(oneHour.total("seconds")).toBe(3_600);
        expect(oneHour.total("minutes")).toBe(60);
        expect(oneHour.total("hours")).toBe(1);
        expect(oneHour.total("days")).toBeCloseTo(1 / 24, 6);
        expect(oneHour.total("weeks")).toBeCloseTo(1 / (24 * 7), 6);
        expect(oneHour.total("months")).toBeCloseTo(1 / (24 * 30.4375), 6);
        expect(oneHour.total("years")).toBeCloseTo(1 / (24 * 365.2425), 6);
    });
});

describe("Duration — predicates", () =>
{
    test("isZero() returns true only for the all-zero duration", () =>
    {
        // Any non-zero field disqualifies — including the smallest
        // unit (milliseconds).
        expect(Duration.ZERO.isZero()).toBe(true);
        expect(Duration.of({}).isZero()).toBe(true);
        expect(Duration.ofMilliseconds(1).isZero()).toBe(false);
        expect(Duration.ofYears(1).isZero()).toBe(false);
    });

    test("isNegative() returns true when the approximate total is < 0", () =>
    {
        // The approximate total is what powers comparison and sign
        // detection — `negated()` produces a negative result, `abs()`
        // produces a non-negative one.
        expect(Duration.ofHours(-1).isNegative()).toBe(true);
        expect(Duration.ofHours(1).isNegative()).toBe(false);
        expect(Duration.ZERO.isNegative()).toBe(false);
    });

    test("isPositive() returns true when the approximate total is > 0", () =>
    {
        expect(Duration.ofHours(1).isPositive()).toBe(true);
        expect(Duration.ofHours(-1).isPositive()).toBe(false);
        expect(Duration.ZERO.isPositive()).toBe(false);
    });

    test("isZero() / isNegative() / isPositive() are mutually exclusive — every duration matches exactly one", () =>
    {
        // Property-based check on a handful of inputs. Without this
        // pin, a future refactor could introduce a "boundary"
        // duration that's classified as both zero and positive.
        const cases = [
            Duration.ZERO,
            Duration.ofMilliseconds(1),
            Duration.ofMilliseconds(-1),
            Duration.ofMonths(-1),
            Duration.ofYears(100),
        ];

        for (const duration of cases)
        {
            const exactly = [duration.isZero(), duration.isNegative(), duration.isPositive()].filter(Boolean).length;
            expect(exactly).toBe(1);
        }
    });

    test("hasCalendarUnits() returns true only when years OR months is non-zero", () =>
    {
        // Weeks and days are fixed-length under the ISO model, so
        // `hasCalendarUnits` reports `false` for week-only and
        // day-only durations. Pinning this guards against a
        // regression that incorrectly promotes weeks/days into the
        // calendar category.
        expect(Duration.ofYears(1).hasCalendarUnits()).toBe(true);
        expect(Duration.ofMonths(1).hasCalendarUnits()).toBe(true);
        expect(Duration.ofWeeks(1).hasCalendarUnits()).toBe(false);
        expect(Duration.ofDays(1).hasCalendarUnits()).toBe(false);
        expect(Duration.ZERO.hasCalendarUnits()).toBe(false);
    });
});

describe("Duration — equals (strict field-by-field)", () =>
{
    test("two durations with identical fields compare equal", () =>
    {
        const left = Duration.of({ days: 5, hours: 3 });
        const right = Duration.of({ days: 5, hours: 3 });

        expect(left.equals(right)).toBe(true);
    });

    test("structurally different durations with the same total are NOT equal", () =>
    {
        // The documented contract — `P7D` ≠ `P1W` even though they
        // have identical totals. Pinning this means downstream
        // code that wants total-based comparison must reach for
        // `compareTo` / `total`.
        const sevenDays = Duration.ofDays(7);
        const oneWeek = Duration.ofWeeks(1);

        expect(sevenDays.equals(oneWeek)).toBe(false);
    });

    test("equality is not affected by zero-valued sibling fields", () =>
    {
        // `Duration.of({days: 5})` and `Duration.of({days: 5, hours: 0})`
        // are constructed differently but should compare equal —
        // every missing field defaults to zero.
        const sparse = Duration.of({ days: 5 });
        const padded = Duration.of({ days: 5, hours: 0, minutes: 0, seconds: 0, milliseconds: 0 });

        expect(sparse.equals(padded)).toBe(true);
    });

    test("a sign difference defeats equality", () =>
    {
        expect(Duration.ofHours(1).equals(Duration.ofHours(-1))).toBe(false);
    });
});

describe("Duration.compareTo — approximate ordering via total milliseconds", () =>
{
    test("returns -1 when this < other", () =>
    {
        expect(Duration.ofMinutes(1).compareTo(Duration.ofMinutes(2))).toBe(-1);
    });

    test("returns 1 when this > other", () =>
    {
        expect(Duration.ofMinutes(2).compareTo(Duration.ofMinutes(1))).toBe(1);
    });

    test("returns 0 when totals are equal", () =>
    {
        expect(Duration.ofMinutes(1).compareTo(Duration.ofMinutes(1))).toBe(0);
    });

    test("compares structurally-different durations by total — `P1W` and `P7D` are equal under compareTo", () =>
    {
        // The orthogonal counterpart to `equals` — comparison flat
        // totals while equality demands structural identity.
        expect(Duration.ofWeeks(1).compareTo(Duration.ofDays(7))).toBe(0);
    });

    test("calendar-bearing comparisons use the approximate Gregorian average", () =>
    {
        // 1 year ≈ 365.2425 days under the framework's fixed
        // average. Pinning this against a hand-computed comparator
        // documents the constant — a refactor that swaps to a
        // different average will fall out here.
        const oneYear = Duration.ofYears(1);
        const threeSixtyFiveDays = Duration.ofDays(365);

        expect(oneYear.compareTo(threeSixtyFiveDays)).toBe(1);
    });
});

describe("Duration — serialisation (toJSON / toString / toHuman)", () =>
{
    test("toJSON() returns the ISO 8601 duration string", () =>
    {
        // Used implicitly when a duration is serialised through
        // `JSON.stringify` — the framework standardises on ISO 8601
        // for wire format.
        const duration = Duration.of({ days: 1, hours: 2 });

        expect(duration.toJSON()).toBe("P1DT2H");
    });

    test("toString() matches toJSON for round-trip consistency", () =>
    {
        const duration = Duration.of({ hours: 1, minutes: 30 });

        expect(duration.toString()).toBe(duration.toJSON());
    });

    test("toJSON() handles ZERO with the conventional 'PT0S'", () =>
    {
        // Bare 'P' is invalid ISO 8601, so the framework emits the
        // conventional minimum form for the zero duration.
        expect(Duration.ZERO.toJSON()).toBe("PT0S");
    });

    test("toHuman() renders English phrases with appropriate inflection", () =>
    {
        // Singular vs plural inflection — pinning a sample of both
        // forms keeps the renderer honest about apostrophes,
        // pluralisation, and word spacing.
        expect(Duration.ofDays(1).toHuman()).toBe("1 day");
        expect(Duration.ofDays(2).toHuman()).toBe("2 days");
        expect(Duration.ofHours(3).plus(Duration.ofMinutes(30)).toHuman()).toBe("3 hours 30 minutes");
    });

    test("toHuman() of ZERO is '0 seconds' rather than the empty string", () =>
    {
        // The empty render would be technically smaller but is
        // unreadable. Pin the verbose form so the renderer always
        // produces something meaningful for log lines.
        expect(Duration.ZERO.toHuman()).toBe("0 seconds");
    });

    test("toHuman() of a calendar-bearing duration includes the calendar fields", () =>
    {
        const calendar = Duration.of({ years: 1, months: 2, days: 3 });

        expect(calendar.toHuman()).toBe("1 year 2 months 3 days");
    });
});

describe("Duration — JSON.stringify integration", () =>
{
    test("JSON.stringify(duration) routes through toJSON()", () =>
    {
        // The standard JS toJSON hook — pinning that an embedded
        // duration in an object produces the ISO string rather than
        // the field bag.
        const duration = Duration.of({ hours: 1 });

        const serialised = JSON.stringify({ window: duration });

        expect(serialised).toBe('{"window":"PT1H"}');
    });
});

/**
 * Construction-time validation. `Duration` enforces two invariants
 * the rest of the module relies on:
 *
 *   1. **Finiteness** — `NaN` / `±Infinity` in any field corrupts
 *      `Instant.plus(duration)` because the resulting epoch bypasses
 *      `Instant.assertFiniteEpoch`. The same trap was reachable
 *      historically via `Duration.parse` on a 320-digit numeric
 *      string (where `Number.parseFloat` silently rounds to
 *      `Infinity`).
 *   2. **Sign uniformity** — a mixed-sign bag like
 *      `{ years: 1, hours: -1 }` has no compliant ISO 8601
 *      rendering. `toIso()` calls `abs()` on the *total*, so a
 *      mixed-sign bag would emit `P1YT-1H` or similar that no
 *      parser accepts.
 *
 * Both rules match TC39 Temporal's `Duration` construction contract.
 * The validation lives in the single private constructor — every
 * factory and every arithmetic operation funnels through it, so the
 * coverage is comprehensive without per-method audits.
 */
describe("Duration — finiteness invariant", () =>
{
    test("Duration.of({ hours: NaN }) throws RangeError naming the offending field", () =>
    {
        // Without this guard, the NaN flows through `Duration.plus`,
        // `Instant.plus(duration)`, and corrupts the resulting
        // `Instant` — every downstream operation (`toIso`, `atZone`,
        // comparisons) then produces garbage. The error message
        // names the field so a debugging caller can spot the source.
        expect(() => Duration.of({ hours: Number.NaN })).toThrow(RangeError);
        expect(() => Duration.of({ hours: Number.NaN })).toThrow(/hours/);
    });

    test("Duration.of rejects ±Infinity in any field", () =>
    {
        // Every field gets the same check. Hitting two distinct
        // fields (one positive, one negative infinity) is the
        // smallest test that proves the loop covers more than one
        // case and that both infinities are caught.
        expect(() => Duration.of({ seconds: Number.POSITIVE_INFINITY })).toThrow(RangeError);
        expect(() => Duration.of({ years: Number.NEGATIVE_INFINITY })).toThrow(RangeError);
    });

    test("Duration.parse rejects a numeric component so large parseFloat yields Infinity", () =>
    {
        // The canary case from the original review. `Number.parseFloat`
        // on a 320-digit string returns `Infinity` without throwing —
        // before this guard, the parser would happily wrap the
        // Infinity into a `Duration`. The construction-time check
        // catches it on the way out of the parser regardless of how
        // the parser itself behaves.
        const huge = "9".repeat(320);
        expect(() => Duration.parse(`PT${huge}S`)).toThrow(RangeError);
    });

    test("Duration.ofHours(NaN) and Duration.ofMilliseconds(Infinity) also reject", () =>
    {
        // Single-field factories share the same private constructor,
        // so they inherit the guard. Pinning a couple here so a
        // future refactor that bypasses the constructor for a
        // perf-shortcut can't re-open the hole.
        expect(() => Duration.ofHours(Number.NaN)).toThrow(RangeError);
        expect(() => Duration.ofMilliseconds(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    });

    test("multipliedBy(Infinity) rejects via the same construction-time check", () =>
    {
        // `multipliedBy` produces a new `Duration` through the same
        // constructor, so any scalar that promotes a field to a
        // non-finite value surfaces as a clean `RangeError` rather
        // than a quietly broken duration.
        expect(() => Duration.ofHours(1).multipliedBy(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    });
});

describe("Duration — sign-uniformity invariant", () =>
{
    test("Duration.of({ years: 1, hours: -1 }) rejects mixed-sign field bags", () =>
    {
        // The headline TC39-alignment case. A mixed-sign bag has no
        // single ISO 8601 rendering — the framework rejects it at
        // construction so `toIso()` never has to invent one.
        expect(() => Duration.of({ years: 1, hours: -1 })).toThrow(RangeError);
        // Error message must name both offending fields so the
        // caller can locate the inconsistency without rerunning
        // under a debugger.
        expect(() => Duration.of({ years: 1, hours: -1 })).toThrow(/years/);
        expect(() => Duration.of({ years: 1, hours: -1 })).toThrow(/hours/);
    });

    test("an all-negative field bag is accepted — uniform sign is what matters", () =>
    {
        // The rule is uniformity, not positivity. A negative-only
        // duration is a normal value (e.g. `-P1Y2M3D`).
        const negative = Duration.of({ years: -1, months: -2, days: -3 });
        expect(negative.years).toBe(-1);
        expect(negative.toIso()).toBe("-P1Y2M3D");
    });

    test("zero-valued fields are neutral and don't trip the sign check", () =>
    {
        // `0 === -0` in JavaScript, so `negated()` of a zero field
        // doesn't pollute the sign-uniformity check either. Pin
        // both shapes — explicit zeros from the caller and zeros
        // produced by `negated()` of `ZERO`.
        expect(() => Duration.of({ years: 1, hours: 0, minutes: 0 })).not.toThrow();
        expect(() => Duration.ZERO.negated()).not.toThrow();
    });

    test("plus() that would produce a mixed-sign result throws — arithmetic is not an escape valve", () =>
    {
        // The construction seam is the single source of truth, so
        // arithmetic that synthesises a mixed-sign bag also rejects.
        // The alternative — letting `plus` produce mixed-sign
        // durations — would silently reintroduce the `toIso()` bug
        // through a different door. Pin the consistency.
        const positiveYear = Duration.of({ years: 1 });
        const negativeHour = Duration.of({ hours: -1 });

        expect(() => positiveYear.plus(negativeHour)).toThrow(RangeError);
    });

    test("minus(other) that would produce a mixed-sign result also rejects", () =>
    {
        // `minus` delegates to `plus(other.negated())`, so it
        // inherits the guard. Same reasoning as the `plus` case.
        const positiveYear = Duration.of({ years: 1 });
        const positiveHour = Duration.of({ hours: 1 });

        expect(() => positiveYear.minus(positiveHour)).toThrow(RangeError);
    });

    test("plus() of two same-sign durations succeeds — only sign conflict is rejected", () =>
    {
        // The positive-confirmation half of the symmetry: same-sign
        // arithmetic must keep working. If this regressed, the
        // sign-uniformity check would be overzealous and break
        // normal use.
        const oneYear = Duration.of({ years: 1 });
        const oneMonth = Duration.of({ months: 1 });

        const sum = oneYear.plus(oneMonth);
        expect(sum.years).toBe(1);
        expect(sum.months).toBe(1);
    });
});
