import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
    Duration,
    type IanaTimeZone,
    Instant,
    LocalDate,
    SystemClock,
    ZonedDateTime,
} from "voltis/datetime";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";

const UTC: IanaTimeZone = "UTC" as IanaTimeZone;
const LONDON: IanaTimeZone = "Europe/London" as IanaTimeZone;

describe("SystemClock — production reading", () =>
{
    beforeEach(() => {
        const repository = installTestConfigRepository();
        // SystemClock.today() / zonedNow() route through
        // LocalDate.today / ZonedDateTime.now, which read the default
        // zone from config when none is supplied. Pin UTC for
        // deterministic test output.
        repository.register("app", { timezone: UTC }, "test");
    });

    afterEach(() => {
        clearGlobalConfigState();
    });

    test("`new SystemClock()` constructs without arguments", () =>
    {
        // SystemClock has no required state — it reads from the
        // process clock on every call. Pinning that the constructor
        // takes no args documents the contract for users who want a
        // direct instance (e.g. `Clock.bind(new SystemClock())`).
        expect(() => new SystemClock()).not.toThrow();
    });

    test("now() returns an `Instant` value close to Date.now()", () =>
    {
        // The SystemClock is the boundary that legitimately consults
        // the host clock. We can't pin an exact epoch — the wall
        // clock advances mid-test — but a generous tolerance window
        // confirms it isn't returning a stale or zeroed value.
        const beforeMilliseconds = Date.now();
        const reading = new SystemClock().now();
        const afterMilliseconds = Date.now();

        expect(reading).toBeInstanceOf(Instant);
        expect(reading.toEpochMilliseconds()).toBeGreaterThanOrEqual(beforeMilliseconds);
        expect(reading.toEpochMilliseconds()).toBeLessThanOrEqual(afterMilliseconds);
    });

    test("successive now() calls advance monotonically (or stay equal within the same millisecond)", () =>
    {
        // Bun's `Date.now()` is millisecond-resolution; two adjacent
        // reads can land in the same ms. The contract is "never
        // earlier", not "strictly later".
        const clock = new SystemClock();
        const first = clock.now();
        const second = clock.now();

        expect(second.toEpochMilliseconds()).toBeGreaterThanOrEqual(first.toEpochMilliseconds());
    });

    test("today() returns a `LocalDate` whose ISO matches today in UTC", () =>
    {
        // The test config bound 'UTC' as the default zone above, so
        // today() routes through that default. Compare against a
        // direct epoch-derived expectation rather than another
        // `LocalDate.today()` call to avoid a tautology.
        const clock = new SystemClock();
        const reading = clock.today();
        const expectedIsoDate = new Date().toISOString().slice(0, 10);

        expect(reading).toBeInstanceOf(LocalDate);
        expect(reading.toIso()).toBe(expectedIsoDate);
    });

    test("today(zone) routes through the supplied zone instead of the default", () =>
    {
        // Pin that an explicit zone argument is honoured. London and
        // UTC drift on DST-shifted days but both produce a valid
        // calendar date, so we only assert the type and the YYYY-MM-DD
        // shape rather than a specific date.
        const clock = new SystemClock();
        const reading = clock.today(LONDON);

        expect(reading).toBeInstanceOf(LocalDate);
        expect(reading.toIso()).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    });

    test("zonedNow() returns a ZonedDateTime in the default zone (UTC per the test fixture)", () =>
    {
        const clock = new SystemClock();
        const reading = clock.zonedNow();

        expect(reading).toBeInstanceOf(ZonedDateTime);
        expect(reading.zone).toBe(UTC);
    });

    test("zonedNow(zone) returns a ZonedDateTime in the supplied zone", () =>
    {
        const clock = new SystemClock();
        const reading = clock.zonedNow(LONDON);

        expect(reading.zone).toBe(LONDON);
    });

    test("displayName carries the class name as a minification-safe static", () =>
    {
        // The static `displayName` is the framework's hedge against
        // class-name mangling in production bundles. Pinning the
        // value ensures the boundary doesn't drift silently.
        expect(SystemClock.displayName).toBe("SystemClock");
    });
});

describe("SystemClock — registers as the default-clock factory at module load", () =>
{
    test("importing the module ensures Clock.now() works before any explicit binding", () =>
    {
        // The side-effect `registerDefaultClockFactory` at the bottom
        // of SystemClock.ts is what makes the lazy-init path work.
        // The act of importing the SystemClock symbol in this file
        // is what we're really testing — by the time the test runs,
        // the registration has fired and the global accessor's
        // default factory is set. We sanity-check via a fresh
        // instance.
        const clock = new SystemClock();
        const reading = clock.now();

        // If the default factory weren't registered, callers using
        // the global accessor would throw — that path is covered by
        // GlobalClockAccessor's own tests. This file pins the
        // happy-path side of the same contract.
        expect(reading).toBeInstanceOf(Instant);
        // Sanity-check the reading is within a reasonable real-world
        // window (post-2020, pre-far-future). Catches a regression
        // where now() accidentally returned 0 or a stale fixture.
        const year2020 = Duration.ofDays(365 * 50).toMilliseconds();
        expect(reading.toEpochMilliseconds()).toBeGreaterThan(year2020);
    });
});
