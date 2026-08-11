import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
    Clock,
    clock,
    Duration,
    FrozenClock,
    type IanaTimeZone,
    Instant,
    LocalDate,
    now,
    today,
    ZonedDateTime,
} from "voltis/datetime";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";

const UTC: IanaTimeZone = "UTC" as IanaTimeZone;
const LONDON: IanaTimeZone = "Europe/London" as IanaTimeZone;
const FROZEN_INSTANT = Instant.fromIso("2024-06-15T12:00:00.000Z");

describe("DateTime helpers — `now()`, `today()`, `clock()` thin wrappers", () =>
{
    beforeEach(() => {
        const repository = installTestConfigRepository();
        repository.register("app", { timezone: UTC }, "test");
        Clock.bind(new FrozenClock(FROZEN_INSTANT));
    });

    afterEach(() => {
        Clock.restore();
        clearGlobalConfigState();
    });

    test("`now()` returns the currently-bound Clock's now() reading", () =>
    {
        // The helper is sugar over `Clock.now()` — pinning that the
        // function actually delegates to the bound clock rather than
        // (e.g.) constructing a fresh SystemClock.
        expect(now().equals(FROZEN_INSTANT)).toBe(true);
    });

    test("`now()` reflects subsequent rebinds", () =>
    {
        // Rebinding to a different frozen instant must change what
        // `now()` returns on the very next call — the helper holds
        // no cached reference to the original clock.
        const replacement = Instant.fromIso("2030-01-01T00:00:00Z");
        Clock.bind(new FrozenClock(replacement));

        expect(now().equals(replacement)).toBe(true);
    });

    test("`today()` returns the calendar date derived from the bound clock in the default zone", () =>
    {
        const date = today();

        expect(date).toBeInstanceOf(LocalDate);
        expect(date.toIso()).toBe("2024-06-15");
    });

    test("`today(zone)` honours an explicit zone override", () =>
    {
        // The frozen instant 12:00Z reads as 13:00 BST on the same
        // calendar day in London — date unchanged. Pin both the
        // type and the date.
        const dateInLondon = today(LONDON);

        expect(dateInLondon).toBeInstanceOf(LocalDate);
        expect(dateInLondon.toIso()).toBe("2024-06-15");
    });

    test("`clock()` returns the currently-bound Clock instance", () =>
    {
        // Useful when a piece of code needs to thread the framework's
        // clock through an API surface that takes a Clock rather than
        // an Instant. Pin that the returned reference IS the bound
        // clock, not a fresh SystemClock.
        const reference = clock();

        expect(reference).toBeInstanceOf(FrozenClock);
        expect(reference.now().equals(FROZEN_INSTANT)).toBe(true);
    });

    test("`clock()` tracks rebinds — the previously returned reference is the OLD clock", () =>
    {
        // `clock()` is a snapshot of the current binding; a stored
        // reference does not automatically point at the new clock
        // after a rebind. This pins that behaviour so a future
        // refactor that introduces a proxy doesn't silently change
        // the contract.
        const beforeRebind = clock();
        const replacement = new FrozenClock(Instant.fromIso("2030-01-01T00:00:00Z"));
        Clock.bind(replacement);
        const afterRebind = clock();

        // The reference returned BEFORE the rebind still points at
        // the old clock; the reference returned AFTER is the new one.
        expect(beforeRebind).not.toBe(afterRebind);
        expect(afterRebind).toBe(replacement);
    });

    test("`now()` and `Clock.now()` produce equal readings (helpers and facade agree)", () =>
    {
        // Belt-and-braces: the helpers are documented as facade
        // sugar, so they must produce byte-equal output to the
        // static Clock method.
        expect(now().equals(Clock.now())).toBe(true);
    });

    test("`today()` and `Clock.today()` produce equal readings", () =>
    {
        expect(today().toIso()).toBe(Clock.today().toIso());
    });

    test("`clock()` and `Clock.current()` return the same reference", () =>
    {
        expect(clock()).toBe(Clock.current());
    });
});

describe("DateTime helpers — Clock-static facade integration", () =>
{
    beforeEach(() => {
        const repository = installTestConfigRepository();
        repository.register("app", { timezone: UTC }, "test");
    });

    afterEach(() => {
        Clock.restore();
        clearGlobalConfigState();
    });

    test("`Clock.zonedNow(zone)` returns a ZonedDateTime carrying the bound clock's reading", () =>
    {
        // Routes through the static facade — covers the public path
        // most callers reach for when they want "now in some zone".
        Clock.bind(new FrozenClock(FROZEN_INSTANT));

        const reading = Clock.zonedNow(LONDON);

        expect(reading).toBeInstanceOf(ZonedDateTime);
        expect(reading.zone).toBe(LONDON);
        expect(reading.instant.equals(FROZEN_INSTANT)).toBe(true);
    });

    test("`Clock.freeze(instant)` swaps in a FrozenClock that subsequent helpers see", () =>
    {
        // `Clock.freeze(...)` is the ergonomic shortcut for tests
        // that just want to pin an instant. After freeze, `now()`
        // must return that instant.
        const target = Instant.fromIso("2025-03-15T08:00:00Z");
        Clock.freeze(target);

        expect(now().equals(target)).toBe(true);
    });

    test("`Clock.travel(duration)` re-freezes at now + duration", () =>
    {
        // Sequence: freeze, then travel forward — the helper is
        // documented as `freeze(now().plus(duration))`. Pinning the
        // composition rather than each step alone catches a
        // regression that swaps freeze/travel call ordering.
        const start = Instant.fromIso("2024-06-15T12:00:00Z");
        Clock.freeze(start);

        const elapsedHours = 3;
        Clock.travel(Duration.ofHours(elapsedHours));

        expect(now().toEpochMilliseconds()).toBe(start.toEpochMilliseconds() + elapsedHours * 60 * 60 * 1_000);
    });

    test("`Clock.restore()` returns to a fresh SystemClock", () =>
    {
        // Pinning the restore path so a test that called freeze()
        // doesn't accidentally leak its frozen state into adjacent
        // tests. The afterEach in this file also calls restore() —
        // this test pins what restore() actually does.
        Clock.freeze(FROZEN_INSTANT);
        expect(now().equals(FROZEN_INSTANT)).toBe(true);

        Clock.restore();

        // After restore, `now()` should read approximately the real
        // wall clock. A coarse check is fine — we just need to
        // confirm it's NOT the frozen value.
        expect(now().equals(FROZEN_INSTANT)).toBe(false);
    });
});
