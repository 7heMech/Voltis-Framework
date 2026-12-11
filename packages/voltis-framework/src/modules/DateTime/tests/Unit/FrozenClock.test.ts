import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
    FrozenClock,
    type IanaTimeZone,
    Instant,
    LocalDate,
    ZonedDateTime,
} from "voltis/datetime";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";

const UTC: IanaTimeZone = "UTC" as IanaTimeZone;
const LONDON: IanaTimeZone = "Europe/London" as IanaTimeZone;

const REFERENCE_INSTANT = Instant.fromIso("2024-06-15T12:00:00.000Z");

describe("FrozenClock — fixed-instant semantics", () =>
{
    beforeEach(() => {
        const repository = installTestConfigRepository();
        repository.register("app", { timezone: UTC }, "test");
    });

    afterEach(() => {
        clearGlobalConfigState();
    });

    test("now() always returns the instant supplied at construction", () =>
    {
        // The defining property of FrozenClock — the same instant
        // every call, regardless of wall-clock progression.
        const clock = new FrozenClock(REFERENCE_INSTANT);

        const first = clock.now();
        const second = clock.now();

        expect(first.equals(REFERENCE_INSTANT)).toBe(true);
        expect(second.equals(REFERENCE_INSTANT)).toBe(true);
        expect(first.equals(second)).toBe(true);
    });

    test("now() returns the exact same Instant reference on repeat calls", () =>
    {
        // `Instant` is value-typed but we cache the reference rather
        // than re-allocating on every call. Pinning reference
        // identity guards against a regression that would allocate
        // a new Instant per read — measurable in a hot test loop.
        const clock = new FrozenClock(REFERENCE_INSTANT);

        expect(clock.now()).toBe(clock.now());
    });

    test("today() derives the calendar date from the frozen instant in the default zone", () =>
    {
        // With default zone = UTC and the reference instant at
        // 12:00Z on 2024-06-15, today() must read 2024-06-15.
        const clock = new FrozenClock(REFERENCE_INSTANT);

        const reading = clock.today();

        expect(reading).toBeInstanceOf(LocalDate);
        expect(reading.toIso()).toBe("2024-06-15");
    });

    test("today(zone) honours an explicit zone argument", () =>
    {
        // London is BST (+01:00) in June — 12:00Z reads as 13:00
        // local, same calendar date. Pin both this date and the more
        // interesting date-flip case to catch a "zone is ignored" bug.
        const clock = new FrozenClock(REFERENCE_INSTANT);

        expect(clock.today(LONDON).toIso()).toBe("2024-06-15");

        // Late-night UTC + west-of-UTC zone exposes the date flip.
        // 2024-06-15T23:30Z reads as 2024-06-15T19:30 in New York —
        // same calendar date. Move to 03:30Z next day to land on
        // 2024-06-14 in New York's evening.
        const lateNightInUtc = new FrozenClock(Instant.fromIso("2024-06-15T03:30:00Z"));
        const newYork = "America/New_York" as IanaTimeZone;

        expect(lateNightInUtc.today(newYork).toIso()).toBe("2024-06-14");
    });

    test("zonedNow() returns a ZonedDateTime carrying the frozen instant in the default zone", () =>
    {
        const clock = new FrozenClock(REFERENCE_INSTANT);

        const reading = clock.zonedNow();

        expect(reading).toBeInstanceOf(ZonedDateTime);
        expect(reading.zone).toBe(UTC);
        expect(reading.instant.equals(REFERENCE_INSTANT)).toBe(true);
    });

    test("zonedNow(zone) renders the frozen instant through the supplied zone", () =>
    {
        const clock = new FrozenClock(REFERENCE_INSTANT);

        const reading = clock.zonedNow(LONDON);

        expect(reading.zone).toBe(LONDON);
        // 12:00Z = 13:00 BST on 2024-06-15
        expect(reading.hour).toBe(13);
        expect(reading.instant.equals(REFERENCE_INSTANT)).toBe(true);
    });

    test("multiple FrozenClock instances with the same instant produce equal readings", () =>
    {
        // FrozenClock instances are interchangeable when constructed
        // with equal instants. Pinning this guards against future
        // changes that might bake instance identity into the result
        // (e.g. caching keyed on the clock reference).
        const clockA = new FrozenClock(REFERENCE_INSTANT);
        const clockB = new FrozenClock(Instant.fromIso("2024-06-15T12:00:00.000Z"));

        expect(clockA.now().equals(clockB.now())).toBe(true);
    });

    test("FrozenClock is immutable — calling now() does not mutate the frozen instant", () =>
    {
        // Property-based check: take a reading, advance "real" time
        // (10ms sleep simulator via Date.now snapshot), take another
        // reading, and verify they're identical. The "real time"
        // delta is irrelevant to a frozen clock.
        const clock = new FrozenClock(REFERENCE_INSTANT);

        const firstReading = clock.now();
        // Force a non-trivial epoch advance between reads.
        const before = Date.now();
        while (Date.now() === before) { /* spin */ }
        const secondReading = clock.now();

        expect(secondReading.toEpochMilliseconds()).toBe(firstReading.toEpochMilliseconds());
    });

    test("displayName is the class name for minification-safe diagnostics", () =>
    {
        expect(FrozenClock.displayName).toBe("FrozenClock");
    });
});

describe("FrozenClock — DST-edge frozen instants", () =>
{
    beforeEach(() => {
        const repository = installTestConfigRepository();
        repository.register("app", { timezone: UTC }, "test");
    });

    afterEach(() => {
        clearGlobalConfigState();
    });

    test("freezing on a DST overlap day still renders correctly in the affected zone", () =>
    {
        // 2024-10-27 01:30 UTC = the disambiguation-prone moment in
        // Europe/London (clocks fall back from BST to GMT at
        // 02:00 BST → 01:00 GMT). 01:30Z is unambiguously inside the
        // GMT period that follows the transition, so reading
        // `zonedNow('Europe/London')` should return 01:30 GMT.
        const clock = new FrozenClock(Instant.fromIso("2024-10-27T01:30:00Z"));
        const reading = clock.zonedNow(LONDON);

        expect(reading.hour).toBe(1);
        expect(reading.minute).toBe(30);
        expect(reading.isDaylightSaving()).toBe(false);
    });
});
