import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Clock, Duration, FrozenClock, Instant, SystemClock } from "voltis/datetime";
import { DateTimeFrameworkModule } from "@voltis/modules/DateTime/DateTimeFrameworkModule";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

describe("DateTimeFrameworkModule — Clock DI registration is transient", () =>
{
    // Regression: the registration used to be a *singleton* factory.
    // That meant the first `container.resolve(Clock)` captured
    // whatever backend was bound at that moment, and every subsequent
    // resolve returned the cached singleton — silently ignoring any
    // later `Clock.freeze(...)` call. The JSDoc claimed the injected
    // reference "reflects whatever backend was bound at resolve time",
    // which was only true for the very first resolve.
    //
    // Switching to a transient factory means each resolve reads the
    // current binding. Services that cache the injected reference
    // still hold the resolved instance (see Clock JSDoc), but at
    // least the moment of capture is at *their* construction, not
    // some unrelated earlier resolve in the same container.

    beforeEach(() =>
    {
        // Reset the global binding before each test so the previous
        // test's `Clock.freeze(...)` can't leak between tests.
        Clock.restore();
    });

    afterEach(() =>
    {
        Clock.restore();
    });

    test("each `container.resolve(Clock)` returns the currently bound backend", async () =>
    {
        const container = createTestServiceContainer();
        new DateTimeFrameworkModule().register(container);

        // With the default SystemClock bound at registration.
        const first = await container.resolve(Clock);
        expect(first).toBeInstanceOf(SystemClock);

        // Freeze, then resolve again — must observe the freeze.
        Clock.freeze(Instant.fromIso("2024-01-15T10:00:00Z"));
        const second = await container.resolve(Clock);
        expect(second).toBeInstanceOf(FrozenClock);

        // Restore, then resolve once more — back to SystemClock.
        Clock.restore();
        const third = await container.resolve(Clock);
        expect(third).toBeInstanceOf(SystemClock);
    });

    test("freezing the clock takes effect at the NEXT resolve, not the previous one", async () =>
    {
        const container = createTestServiceContainer();
        new DateTimeFrameworkModule().register(container);

        const beforeFreeze = await container.resolve(Clock);

        Clock.freeze(Instant.fromIso("2024-06-01T00:00:00Z"));

        const afterFreeze = await container.resolve(Clock);

        // The previously-resolved reference is what the caller cached
        // — it remains a SystemClock and is unaffected by the freeze.
        // The new resolve returns the FrozenClock.
        expect(beforeFreeze).toBeInstanceOf(SystemClock);
        expect(afterFreeze).toBeInstanceOf(FrozenClock);
    });

    test("`Clock.now()` static reads from the current binding regardless of DI cache", () =>
    {
        // Static facade is always current — that's the canonical
        // pattern recommended in the JSDoc. Pin the behaviour so the
        // docs don't drift from reality.
        const frozenAt = Instant.fromIso("2024-12-25T00:00:00Z");
        Clock.freeze(frozenAt);

        expect(Clock.now().toEpochMilliseconds()).toBe(frozenAt.toEpochMilliseconds());

        Clock.travel(Duration.ofDays(1));

        const expectedAfterTravel = frozenAt.toEpochMilliseconds() + 24 * 60 * 60 * 1000;
        expect(Clock.now().toEpochMilliseconds()).toBe(expectedAfterTravel);
    });

    test("`Clock.travel` accepts a plain DurationFields bag, the same shapes as the point-in-time plus/minus", () =>
    {
        // `travel(durationOrFields)` shares the `Duration | DurationFields`
        // parameter every point-in-time `plus` / `minus` declares, so the
        // ergonomic bag form advances the frozen clock identically to a
        // prebuilt Duration.
        const frozenAt = Instant.fromIso("2024-12-25T00:00:00Z");
        Clock.freeze(frozenAt);

        Clock.travel({ hours: 6, minutes: 30 });

        const expectedAfterTravel = frozenAt.toEpochMilliseconds() + ((6 * 60) + 30) * 60 * 1000;
        expect(Clock.now().toEpochMilliseconds()).toBe(expectedAfterTravel);
    });
});
