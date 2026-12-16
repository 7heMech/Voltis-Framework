import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
    Duration,
    FrozenClock,
    type IanaTimeZone,
    Instant,
    LocalDate,
    OffsetClock,
    ZonedDateTime,
} from "voltis/datetime";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";

const UTC: IanaTimeZone = "UTC" as IanaTimeZone;

const BASE_INSTANT = Instant.fromIso("2024-06-15T12:00:00.000Z");

describe("OffsetClock — wraps a base clock with a fixed shift", () =>
{
    beforeEach(() => {
        const repository = installTestConfigRepository();
        repository.register("app", { timezone: UTC }, "test");
    });

    afterEach(() => {
        clearGlobalConfigState();
    });

    test("now() returns base.now() + offset", () =>
    {
        // The defining property — every reading is shifted by a
        // fixed `Duration` relative to the wrapped base clock.
        const base = new FrozenClock(BASE_INSTANT);
        const offset = Duration.ofHours(2);
        const clock = new OffsetClock(base, offset);

        const reading = clock.now();
        const expectedEpoch = BASE_INSTANT.toEpochMilliseconds() + 2 * 60 * 60 * 1_000;

        expect(reading.toEpochMilliseconds()).toBe(expectedEpoch);
    });

    test("a zero offset is a transparent pass-through", () =>
    {
        // Edge case: a zero-duration offset must behave identically
        // to the wrapped base clock. This pins that there's no
        // hidden additive constant in the offset path.
        const base = new FrozenClock(BASE_INSTANT);
        const clock = new OffsetClock(base, Duration.ZERO);

        expect(clock.now().equals(BASE_INSTANT)).toBe(true);
    });

    test("a negative offset moves readings into the past", () =>
    {
        // Useful for simulating "this service is permanently 5
        // minutes behind production" style scenarios.
        const base = new FrozenClock(BASE_INSTANT);
        const offset = Duration.ofMinutes(-5);
        const clock = new OffsetClock(base, offset);

        const expectedEpoch = BASE_INSTANT.toEpochMilliseconds() - 5 * 60 * 1_000;

        expect(clock.now().toEpochMilliseconds()).toBe(expectedEpoch);
    });

    test("offsetting by hours-precise duration produces hour-precise shift", () =>
    {
        // Property: time-only duration units (hours, minutes,
        // seconds, ms) all reduce to a fixed millisecond shift.
        const base = new FrozenClock(BASE_INSTANT);
        const offset = Duration.ofHours(24);
        const clock = new OffsetClock(base, offset);

        expect(clock.now().toEpochMilliseconds()).toBe(
            BASE_INSTANT.toEpochMilliseconds() + 24 * 60 * 60 * 1_000
        );
    });

    test("today() derives the calendar date from the offset now() — NOT base.today()", () =>
    {
        // If today() routed through base.today() directly, the offset
        // would be silently dropped. The test pins that today()
        // re-derives from the offset-shifted `now()` instant.
        //
        // Setup: base = 2024-06-15T23:30Z (late-night UTC). With
        // +1h offset, the shifted instant is 2024-06-16T00:30Z —
        // the next calendar day in UTC.
        const base = new FrozenClock(Instant.fromIso("2024-06-15T23:30:00Z"));
        const clock = new OffsetClock(base, Duration.ofHours(1));

        const reading = clock.today();

        expect(reading).toBeInstanceOf(LocalDate);
        expect(reading.toIso()).toBe("2024-06-16");
    });

    test("zonedNow() also routes through the offset-shifted instant", () =>
    {
        const base = new FrozenClock(BASE_INSTANT);
        const clock = new OffsetClock(base, Duration.ofMinutes(15));

        const reading = clock.zonedNow();

        expect(reading).toBeInstanceOf(ZonedDateTime);
        expect(reading.instant.toEpochMilliseconds()).toBe(
            BASE_INSTANT.toEpochMilliseconds() + 15 * 60 * 1_000
        );
    });

    test("wrapping another OffsetClock composes offsets correctly", () =>
    {
        // OffsetClock takes any Clock as its base — including another
        // OffsetClock. The composed shift is the sum of the two
        // offsets. Useful pattern: a test that wants "skewed clock +
        // travel-forward" without having to recompute the underlying
        // instant.
        const base = new FrozenClock(BASE_INSTANT);
        const firstOffset = new OffsetClock(base, Duration.ofMinutes(10));
        const stackedOffset = new OffsetClock(firstOffset, Duration.ofMinutes(20));

        const reading = stackedOffset.now();
        const expectedEpoch = BASE_INSTANT.toEpochMilliseconds() + 30 * 60 * 1_000;

        expect(reading.toEpochMilliseconds()).toBe(expectedEpoch);
    });

    test("wrapping a calendar-bearing Duration is rejected — Instant.plus has no zone context", () =>
    {
        // The offset is applied to `Instant`, which has no calendar
        // context. Asking for a "1 month" shift has no defined
        // meaning at the Instant level, so the underlying plus()
        // throws.
        const base = new FrozenClock(BASE_INSTANT);
        const clock = new OffsetClock(base, Duration.ofMonths(1));

        expect(() => clock.now()).toThrow();
    });

    test("displayName is the class name for minification-safe diagnostics", () =>
    {
        expect(OffsetClock.displayName).toBe("OffsetClock");
    });
});
