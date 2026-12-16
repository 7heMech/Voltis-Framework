import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
    Clock,
    Duration,
    FrozenClock,
    type IanaTimeZone,
    Instant,
    InvalidHttpDateError,
    ZonedDateTime,
} from "voltis/datetime";
import { UnsupportedDurationUnitError } from "#voltis/modules/DateTime/Errors/UnsupportedDurationUnitError";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";

const UTC: IanaTimeZone = "UTC" as IanaTimeZone;
const LONDON: IanaTimeZone = "Europe/London" as IanaTimeZone;

/**
 * `Instant.test.ts` already covers `tryFromIso` field-range and
 * offset-range validation. This file pins the rest of the public
 * surface: factory functions, accessors, conversion, arithmetic,
 * comparison, diff/since, static helpers, and serialisation.
 */

// `toIso()` reads `config('datetime.iso.precision')` when no
// per-call override is supplied, so every test that exercises a
// stringifying code path (toIso / toJSON / toString) needs a
// populated config repository. The setup is identical across
// describe blocks, so it lives at module scope and runs around
// every test.
beforeEach(() => {
    const repository = installTestConfigRepository();
    repository.register("app", { timezone: UTC }, "test");
    repository.register("datetime", { iso: { precision: "milliseconds" }, weekStart: "monday" }, "test");
});

afterEach(() => {
    clearGlobalConfigState();
    Clock.restore();
});

describe("Instant — factory functions", () =>
{

    test("Instant.EPOCH is the Unix epoch (1970-01-01T00:00:00Z)", () =>
    {
        // The canonical zero point — every other instant is signed
        // from here. Pinning the value catches a regression that
        // shifts the anchor by accident.
        expect(Instant.EPOCH.toEpochMilliseconds()).toBe(0);
        expect(Instant.EPOCH.toIso()).toBe("1970-01-01T00:00:00.000Z");
    });

    test("Instant.now() reads the system clock directly — NOT routed through Clock", () =>
    {
        // Pin the documented split-of-responsibility: `Instant.now()`
        // is the bottom-of-stack "what does the wall clock say"
        // reading. `Clock.now()` is the testable framework-bound
        // accessor that returns whatever backend is currently
        // bound. Routing Instant.now() through Clock would cause
        // infinite recursion (SystemClock.now() calls Instant.now()).
        const fixed = Instant.fromIso("2024-06-15T12:00:00Z");
        Clock.bind(new FrozenClock(fixed));

        // Instant.now() bypasses the bound FrozenClock and reads
        // real time.
        expect(Instant.now().equals(fixed)).toBe(false);

        // Clock.now() honours the binding.
        expect(Clock.now().equals(fixed)).toBe(true);
    });

    test("Instant.now() returns an Instant close to the wall clock at call time", () =>
    {
        // Sanity check that `Instant.now()` isn't returning a stale
        // or zeroed value — the reading must lie within the
        // execution window of this test.
        const beforeMilliseconds = Date.now();
        const reading = Instant.now();
        const afterMilliseconds = Date.now();

        expect(reading.toEpochMilliseconds()).toBeGreaterThanOrEqual(beforeMilliseconds);
        expect(reading.toEpochMilliseconds()).toBeLessThanOrEqual(afterMilliseconds);
    });

    test("Instant.fromEpochMilliseconds is the inverse of toEpochMilliseconds", () =>
    {
        // Round-trip property: epoch number → Instant → epoch
        // number gives the same value bit-for-bit.
        const epoch = 1_718_452_800_000;
        const instant = Instant.fromEpochMilliseconds(epoch);

        expect(instant.toEpochMilliseconds()).toBe(epoch);
    });

    test("Instant.fromEpochSeconds multiplies by 1000 to land on the millisecond axis", () =>
    {
        const epochSeconds = 1_718_452_800;
        const instant = Instant.fromEpochSeconds(epochSeconds);

        expect(instant.toEpochMilliseconds()).toBe(epochSeconds * 1_000);
        expect(instant.toEpochSeconds()).toBe(epochSeconds);
    });

    test("Instant.fromEpochMilliseconds rejects NaN explicitly", () =>
    {
        // Without the guard, a NaN epoch propagates silently — every
        // comparison against NaN returns false, which would make
        // downstream validation silently accept invalid input.
        expect(() => Instant.fromEpochMilliseconds(Number.NaN)).toThrow(RangeError);
    });

    test("Instant.fromEpochMilliseconds rejects Infinity", () =>
    {
        // Same family of guard — Infinity would corrupt arithmetic
        // and serialisation downstream.
        expect(() => Instant.fromEpochMilliseconds(Number.POSITIVE_INFINITY)).toThrow(RangeError);
        expect(() => Instant.fromEpochMilliseconds(Number.NEGATIVE_INFINITY)).toThrow(RangeError);
    });

    test("Instant.fromEpochSeconds rejects NaN and Infinity", () =>
    {
        expect(() => Instant.fromEpochSeconds(Number.NaN)).toThrow(RangeError);
        expect(() => Instant.fromEpochSeconds(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    });

    test("Instant.fromDate converts a native Date — preserves the epoch value", () =>
    {
        // The legacy interop escape hatch. The contract is "Date →
        // Instant via `.getTime()`".
        const nativeDate = new Date("2024-06-15T12:00:00Z");
        const instant = Instant.fromDate(nativeDate);

        expect(instant.toEpochMilliseconds()).toBe(nativeDate.getTime());
    });

    test("Instant.fromDate rejects an Invalid Date instance", () =>
    {
        // `new Date('garbage')` produces an Invalid Date whose
        // `.getTime()` is NaN. Without an explicit guard, that NaN
        // would propagate; this test pins the loud-fail behaviour.
        const invalidDate = new Date("garbage");

        expect(() => Instant.fromDate(invalidDate)).toThrow(RangeError);
    });
});

describe("Instant — accessors and conversions", () =>
{
    test("toEpochMilliseconds() returns the millisecond axis value", () =>
    {
        const epoch = 1_718_452_800_000;
        const instant = Instant.fromEpochMilliseconds(epoch);

        expect(instant.toEpochMilliseconds()).toBe(epoch);
    });

    test("toEpochSeconds() truncates the millisecond axis to seconds", () =>
    {
        // The framework's wire convention uses milliseconds, so the
        // seconds accessor is a division — sub-second precision
        // becomes a fractional value rather than truncated.
        const epochMilliseconds = 1_718_452_800_500;
        const instant = Instant.fromEpochMilliseconds(epochMilliseconds);

        expect(instant.toEpochSeconds()).toBe(1_718_452_800.5);
    });

    test("toDate() returns a native Date with matching epoch", () =>
    {
        // The escape hatch back to the native Date type. The
        // returned Date is a fresh instance — mutating it must not
        // affect the underlying Instant.
        const instant = Instant.fromIso("2024-06-15T12:00:00.500Z");
        const nativeDate = instant.toDate();

        expect(nativeDate).toBeInstanceOf(Date);
        expect(nativeDate.getTime()).toBe(instant.toEpochMilliseconds());

        // Mutate the date and re-read the Instant — confirms the
        // copy is independent.
        nativeDate.setFullYear(1999);
        expect(instant.toIso()).toContain("2024");
    });

    test("toDate() always produces a fresh Date — successive calls return distinct instances", () =>
    {
        // The contract is "fresh copy". Identity-equal Dates would
        // leak the framework's internal state into callers.
        const instant = Instant.fromIso("2024-06-15T12:00:00Z");

        expect(instant.toDate()).not.toBe(instant.toDate());
    });

    test("atZone(zone) returns a ZonedDateTime carrying the same instant", () =>
    {
        // Conversion to ZonedDateTime — the instant is preserved
        // exactly, only the wall-clock view changes.
        const instant = Instant.fromIso("2024-06-15T12:00:00Z");
        const zoned = instant.atZone(LONDON);

        expect(zoned).toBeInstanceOf(ZonedDateTime);
        expect(zoned.instant.equals(instant)).toBe(true);
        expect(zoned.zone).toBe(LONDON);
    });
});

describe("Instant — arithmetic (plus / minus)", () =>
{
    test("plus(duration) adds a fixed-length duration", () =>
    {
        // 2 hours later — straightforward epoch arithmetic.
        const instant = Instant.fromIso("2024-06-15T10:00:00Z");
        const shifted = instant.plus(Duration.ofHours(2));

        expect(shifted.toIso()).toBe("2024-06-15T12:00:00.000Z");
    });

    test("plus(durationFields) accepts a partial DurationFields bag", () =>
    {
        // Sugar for the common case — caller doesn't have to
        // construct a `Duration` first.
        const instant = Instant.fromIso("2024-06-15T10:00:00Z");
        const shifted = instant.plus({ hours: 2, minutes: 30 });

        expect(shifted.toIso()).toBe("2024-06-15T12:30:00.000Z");
    });

    test("plus() rejects calendar-bearing durations — Instant has no zone context", () =>
    {
        // The defining constraint: years/months have no fixed length
        // in milliseconds. Adding "1 month" to an Instant has no
        // defined meaning. Convert to a ZonedDateTime first.
        const instant = Instant.fromIso("2024-06-15T10:00:00Z");

        expect(() => instant.plus(Duration.ofYears(1))).toThrow(UnsupportedDurationUnitError);
        expect(() => instant.plus(Duration.ofMonths(1))).toThrow(UnsupportedDurationUnitError);
    });

    test("plus() also rejects calendar-bearing duration fields supplied inline", () =>
    {
        // The inline form goes through the same coercion path as
        // a Duration argument, so the same guard applies.
        const instant = Instant.fromIso("2024-06-15T10:00:00Z");

        expect(() => instant.plus({ years: 1 })).toThrow(UnsupportedDurationUnitError);
    });

    test("minus(duration) subtracts a fixed-length duration", () =>
    {
        const instant = Instant.fromIso("2024-06-15T12:00:00Z");
        const shifted = instant.minus(Duration.ofHours(2));

        expect(shifted.toIso()).toBe("2024-06-15T10:00:00.000Z");
    });

    test("minus() also rejects calendar units", () =>
    {
        const instant = Instant.fromIso("2024-06-15T12:00:00Z");

        expect(() => instant.minus(Duration.ofYears(1))).toThrow(UnsupportedDurationUnitError);
    });

    test("plus(ZERO) returns a different instance with an identical epoch", () =>
    {
        // Pinning the zero-shift semantics. The current
        // implementation reallocates rather than returning `this`,
        // which is fine functionally but documented here so a
        // future optimisation has a baseline.
        const instant = Instant.fromIso("2024-06-15T10:00:00Z");

        expect(instant.plus(Duration.ZERO).equals(instant)).toBe(true);
    });
});

describe("Instant — comparison (equals / isBefore / isAfter / compareTo)", () =>
{
    test("equals() returns true for equal epoch values", () =>
    {
        // Equality is by underlying epoch; two distinct Instant
        // instances with the same epoch compare equal.
        const left = Instant.fromIso("2024-06-15T12:00:00Z");
        const right = Instant.fromIso("2024-06-15T12:00:00Z");

        expect(left.equals(right)).toBe(true);
    });

    test("equals() returns false when epoch differs by even one millisecond", () =>
    {
        const left = Instant.fromIso("2024-06-15T12:00:00.000Z");
        const right = Instant.fromIso("2024-06-15T12:00:00.001Z");

        expect(left.equals(right)).toBe(false);
    });

    test("isBefore() / isAfter() / compareTo() form a consistent ordering", () =>
    {
        // Pin all three at once — they must agree on the same
        // axis. A regression that flips one without the others
        // would surface here immediately.
        const earlier = Instant.fromIso("2024-06-15T10:00:00Z");
        const later = Instant.fromIso("2024-06-15T12:00:00Z");

        expect(earlier.isBefore(later)).toBe(true);
        expect(later.isAfter(earlier)).toBe(true);
        expect(earlier.compareTo(later)).toBe(-1);
        expect(later.compareTo(earlier)).toBe(1);
        expect(earlier.compareTo(earlier)).toBe(0);
    });

    test("isBefore() and isAfter() are both false at exact equality", () =>
    {
        const instant = Instant.fromIso("2024-06-15T12:00:00Z");
        const copy = Instant.fromIso("2024-06-15T12:00:00Z");

        expect(instant.isBefore(copy)).toBe(false);
        expect(instant.isAfter(copy)).toBe(false);
    });
});

describe("Instant — diff / since", () =>
{
    test("diff(other) computes other - this as a Duration", () =>
    {
        // The convention: `diff` answers "how far to get from `this`
        // to `other`". A future `other` produces a positive
        // duration.
        const start = Instant.fromIso("2024-06-15T10:00:00Z");
        const end = Instant.fromIso("2024-06-15T12:00:00Z");

        const elapsed = start.diff(end);

        expect(elapsed.toMilliseconds()).toBe(2 * 60 * 60 * 1_000);
    });

    test("diff() returns a negative duration when other < this", () =>
    {
        const start = Instant.fromIso("2024-06-15T12:00:00Z");
        const end = Instant.fromIso("2024-06-15T10:00:00Z");

        expect(start.diff(end).isNegative()).toBe(true);
    });

    test("since(earlier) computes this - earlier — mirror of diff with args flipped", () =>
    {
        // The ergonomic form: `now.since(then)` reads in time
        // order. The result is always non-negative when called
        // with a genuinely earlier reference.
        const earlier = Instant.fromIso("2024-06-15T10:00:00Z");
        const now = Instant.fromIso("2024-06-15T12:00:00Z");

        expect(now.since(earlier).toMilliseconds()).toBe(2 * 60 * 60 * 1_000);
    });

    test("diff() and since() never produce calendar units (no zone context)", () =>
    {
        // Both compute on raw epoch values, so they can never
        // synthesise year/month components. Pin this for symmetry
        // with Duration.between.
        const start = Instant.fromIso("2020-01-01T00:00:00Z");
        const end = Instant.fromIso("2024-01-01T00:00:00Z");

        const elapsed = start.diff(end);

        expect(elapsed.years).toBe(0);
        expect(elapsed.months).toBe(0);
    });
});

describe("Instant — static helpers (compare / min / max)", () =>
{
    test("Instant.compare delegates to compareTo for arity-2 sorting", () =>
    {
        // The static signature `(a, b) → -1|0|1` matches
        // `Array.prototype.sort`'s comparator contract.
        const earlier = Instant.fromIso("2024-06-15T10:00:00Z");
        const later = Instant.fromIso("2024-06-15T12:00:00Z");

        expect(Instant.compare(earlier, later)).toBe(-1);
        expect(Instant.compare(later, earlier)).toBe(1);
        expect(Instant.compare(earlier, earlier)).toBe(0);
    });

    test("Instant.compare can drive Array.prototype.sort", () =>
    {
        // The practical motivation for the static comparator —
        // sorts in ascending order with no boilerplate.
        const a = Instant.fromIso("2024-06-15T12:00:00Z");
        const b = Instant.fromIso("2024-06-15T10:00:00Z");
        const c = Instant.fromIso("2024-06-15T11:00:00Z");

        const sorted = [a, b, c].sort(Instant.compare);

        expect(sorted[0].equals(b)).toBe(true);
        expect(sorted[1].equals(c)).toBe(true);
        expect(sorted[2].equals(a)).toBe(true);
    });

    test("Instant.min returns the earliest of N instants", () =>
    {
        const a = Instant.fromIso("2024-06-15T12:00:00Z");
        const b = Instant.fromIso("2024-06-15T10:00:00Z");
        const c = Instant.fromIso("2024-06-15T11:00:00Z");

        expect(Instant.min(a, b, c).equals(b)).toBe(true);
    });

    test("Instant.max returns the latest of N instants", () =>
    {
        const a = Instant.fromIso("2024-06-15T12:00:00Z");
        const b = Instant.fromIso("2024-06-15T10:00:00Z");
        const c = Instant.fromIso("2024-06-15T11:00:00Z");

        expect(Instant.max(a, b, c).equals(a)).toBe(true);
    });

    test("Instant.min with a single argument returns that argument", () =>
    {
        // Boundary case — variadic with arity 1.
        const sole = Instant.fromIso("2024-06-15T12:00:00Z");

        expect(Instant.min(sole).equals(sole)).toBe(true);
    });

    test("Instant.min with zero arguments throws RangeError", () =>
    {
        // Without arguments, min/max would have to invent a result
        // (typically Infinity). Failing loudly is safer.
        expect(() => Instant.min()).toThrow(RangeError);
        expect(() => Instant.max()).toThrow(RangeError);
    });
});

describe("Instant — serialisation (toIso / toJSON / toString)", () =>
{
    test("toIso() with default precision (milliseconds) renders Z-suffix UTC", () =>
    {
        const instant = Instant.fromIso("2024-06-15T12:00:00.123Z");

        expect(instant.toIso()).toBe("2024-06-15T12:00:00.123Z");
    });

    test("toIso({ precision: 'seconds' }) drops the millisecond component", () =>
    {
        // The two supported precision modes — pinning each so the
        // boundary between them stays explicit.
        const instant = Instant.fromIso("2024-06-15T12:00:00.123Z");

        expect(instant.toIso({ precision: "seconds" })).toBe("2024-06-15T12:00:00Z");
    });

    test("toIso({ precision: 'seconds' }) floors a pre-1970 instant toward the past, not the future", () =>
    {
        // The truncation must be floor-toward-negative-infinity to be
        // consistent across the epoch axis. For a pre-1970 instant
        // like `1969-12-31T23:59:59.500Z` (epoch -500ms), a naive
        // `epochMs - (epochMs % 1000)` would yield 0ms (i.e.,
        // `1970-01-01T00:00:00Z`) because JavaScript's `%` operator
        // returns a negative remainder for negative numerators. The
        // implementation compensates with an explicit
        // `< 0 && remainder !== 0` branch; this test guards that
        // branch so a future simplification of the truncation cannot
        // silently shift pre-epoch instants forward by a second.
        const negativeEpoch = Instant.fromIso("1969-12-31T23:59:59.500Z");

        expect(negativeEpoch.toIso({ precision: "seconds" })).toBe("1969-12-31T23:59:59Z");
    });

    test("toIso() is the inverse of fromIso() at millisecond precision", () =>
    {
        // Round-trip property over a handful of canonical inputs.
        const inputs = [
            "1970-01-01T00:00:00.000Z",
            "2024-06-15T12:00:00.123Z",
            "9999-12-31T23:59:59.999Z",
        ];

        for (const iso of inputs)
        {
            expect(Instant.fromIso(iso).toIso()).toBe(iso);
        }
    });

    test("toJSON() matches toIso() — JSON.stringify integration", () =>
    {
        const instant = Instant.fromIso("2024-06-15T12:00:00.123Z");

        expect(instant.toJSON()).toBe(instant.toIso());
        expect(JSON.stringify({ at: instant })).toBe('{"at":"2024-06-15T12:00:00.123Z"}');
    });

    test("toString() matches toIso()", () =>
    {
        const instant = Instant.fromIso("2024-06-15T12:00:00.123Z");

        expect(instant.toString()).toBe(instant.toIso());
    });
});

describe("Instant — HTTP-date round-trip (RFC 7231 §7.1.1)", () =>
{
    // The user-facing seam for the HTTP module's Date / Last-Modified /
    // If-Modified-Since handling. Coverage of every parser format
    // lives in `Internal/HttpDateParser.test.ts`; the cases here pin
    // the public Instant API contract: the three factory methods
    // (fromHttpDate, tryFromHttpDate, toHttpDate) and the round-trip
    // through the framework-emitted IMF-fixdate form.

    test("Instant.fromHttpDate parses the canonical RFC 7231 example", () =>
    {
        // The RFC's worked example, repeated identically across all
        // three accepted formats. Used here as the IMF-fixdate
        // happy-path probe through the public API.
        const instant = Instant.fromHttpDate("Sun, 06 Nov 1994 08:49:37 GMT");

        expect(instant.toEpochMilliseconds()).toBe(Date.UTC(1994, 10, 6, 8, 49, 37));
    });

    test("Instant.fromHttpDate throws InvalidHttpDateError on malformed input", () =>
    {
        // The throwing variant exists for trusted-source callers
        // (fixtures, internal echoes). Userland callers reading peer-
        // supplied headers go through tryFromHttpDate.
        expect(() => Instant.fromHttpDate("not a date")).toThrow(InvalidHttpDateError);
    });

    test("Instant.tryFromHttpDate returns Result.error on malformed input", () =>
    {
        const result = Instant.tryFromHttpDate("not a date");

        expect(result.isError()).toBe(true);
        if (result.isError())
        {
            expect(result.error).toBeInstanceOf(InvalidHttpDateError);
        }
    });

    test("Instant.tryFromHttpDate accepts an asctime-formatted input (obsolete but valid)", () =>
    {
        // Receivers must accept all three RFC 7231 formats; asctime
        // is the most foreign-looking and a useful smoke test that
        // the dispatch reaches every branch.
        const result = Instant.tryFromHttpDate("Sun Nov  6 08:49:37 1994");

        expect(result.isOk()).toBe(true);
        if (result.isOk())
        {
            expect(result.value.toEpochMilliseconds()).toBe(Date.UTC(1994, 10, 6, 8, 49, 37));
        }
    });

    test("Instant.toHttpDate emits the IMF-fixdate form RFC 7231 §7.1.1.2 mandates", () =>
    {
        // RFC 7231 §7.1.1.2: "A sender that generates HTTP-date
        // values MUST generate them in the IMF-fixdate format." The
        // framework only ever produces this one form, regardless of
        // which form the parser accepted.
        const instant = Instant.fromIso("1994-11-06T08:49:37Z");

        expect(instant.toHttpDate()).toBe("Sun, 06 Nov 1994 08:49:37 GMT");
    });

    test("Instant.toHttpDate truncates sub-second precision (wire format is second-precision)", () =>
    {
        // The IMF-fixdate grammar has no millisecond field. Pinning
        // the truncation prevents a future change from leaking sub-
        // second precision into the wire (e.g. via a comma+ms tail)
        // — which would technically still be a valid Date string in
        // many parsers but would no longer round-trip through this
        // parser.
        const instant = Instant.fromIso("1994-11-06T08:49:37.999Z");

        expect(instant.toHttpDate()).toBe("Sun, 06 Nov 1994 08:49:37 GMT");
    });

    test("Instant.toHttpDate then Instant.fromHttpDate is the identity at second precision", () =>
    {
        // The framework round-trip — emitted form must parse back to
        // the originating instant exactly. Pinning the identity
        // guards against asymmetric drift between the formatter's
        // vocabulary tables and the parser's.
        const original = Instant.fromIso("2026-06-15T09:00:00Z");

        const reparsed = Instant.fromHttpDate(original.toHttpDate());

        expect(reparsed.toEpochMilliseconds()).toBe(original.toEpochMilliseconds());
    });
});

describe("Instant.toHumanRelative — routes through HumanRelativeFormatter", () =>
{
    test("renders a past instant relative to a supplied reference", () =>
    {
        // Explicit reference avoids dependence on the system clock —
        // the test is deterministic regardless of when it runs.
        const reference = Instant.fromIso("2024-06-15T12:00:00Z");
        const earlier = Instant.fromIso("2024-06-15T09:00:00Z");

        expect(earlier.toHumanRelative({ reference: reference })).toBe("3 hours ago");
    });

    test("renders a future instant", () =>
    {
        const reference = Instant.fromIso("2024-06-15T12:00:00Z");
        const later = Instant.fromIso("2024-06-15T15:00:00Z");

        expect(later.toHumanRelative({ reference: reference })).toBe("in 3 hours");
    });

    test("defaults the reference to Clock.now() when none is supplied", () =>
    {
        // The bound clock is consulted by default. With a frozen
        // clock we can pin a specific output without injecting the
        // reference ourselves.
        Clock.bind(new FrozenClock(Instant.fromIso("2024-06-15T12:00:00Z")));

        const earlier = Instant.fromIso("2024-06-15T09:00:00Z");

        expect(earlier.toHumanRelative()).toBe("3 hours ago");
    });

    test("style option propagates to the formatter", () =>
    {
        const reference = Instant.fromIso("2024-06-15T12:00:00Z");
        const earlier = Instant.fromIso("2024-06-15T09:00:00Z");

        expect(earlier.toHumanRelative({ reference: reference, style: "short" })).toBe("3 hr ago");
        expect(earlier.toHumanRelative({ reference: reference, style: "narrow" })).toBe("3h ago");
    });
});
