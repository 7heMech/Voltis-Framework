import { Duration } from "#voltis/modules/DateTime/Duration";
import type { DurationFields } from "#voltis/modules/DateTime/Types/DurationFields";
import {
    getBoundClock,
    requireDefaultClockFactory,
    requireFrozenClockFactory,
    setBoundClock,
} from "#voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import type { IanaTimeZone } from "#voltis/modules/DateTime/Types/IanaTimeZone";
import { ZonedDateTime } from "#voltis/modules/DateTime/ZonedDateTime";

/**
 * The framework's testable "now" source. `Clock` has two faces:
 *
 *  - **Static facade** (canonical): `Clock.now()`, `Clock.today()`,
 *    `Clock.zonedNow()` delegate to the currently bound backend on
 *    *every call*. They are always current — `Clock.freeze(...)` /
 *    `Clock.restore()` take effect immediately for code that calls
 *    these statically. The default backend is a `SystemClock`
 *    (lazy-initialised on first call). **This is the recommended
 *    pattern** for any code path that needs to react to later
 *    `freeze`/`restore` calls.
 *
 *  - **DI injection**: `Clock` is registered as a *transient* factory
 *    in the service container, so each `container.resolve(Clock)`
 *    returns whatever backend is bound at that moment. A test that
 *    calls `Clock.freeze(...)` *before* resolving sees the
 *    `FrozenClock` injected. However, a service that **caches the
 *    injected reference** (the standard constructor-injection
 *    pattern) holds onto the resolved instance — subsequent
 *    `Clock.freeze(...)` calls do *not* update that cached
 *    reference. Constructor-inject `Clock` only if the lifecycle
 *    of your service is short enough that re-resolution covers
 *    every relevant `freeze`; otherwise call `Clock.now()`
 *    statically and let the binding stay live.
 *
 * Tests freeze, travel, and restore time via the static control
 * methods without touching any global JS APIs:
 *
 * ```ts
 * Clock.freeze(Instant.fromIso("2024-01-15T10:00:00Z"));
 * // ...assertions...
 * Clock.restore();
 * ```
 *
 * Concrete backends — `SystemClock`, `FrozenClock`, `OffsetClock` —
 * subclass `Clock` and provide the `now() / today() / zonedNow()`
 * implementations. Userland can subclass `Clock` for custom backends
 * the framework doesn't ship.
 */
export abstract class Clock
{
    public static readonly displayName: string = "Clock";

    /**
     * Returns the current moment on the global UTC timeline.
     * Subclasses implement using their own time source.
     */
    public abstract now(): Instant;

    /**
     * Returns today's calendar date in the supplied zone, or in the
     * configured default zone when omitted (`config('app.timezone')`).
     */
    public abstract today(zone?: IanaTimeZone): LocalDate;

    /**
     * Returns the current zoned datetime in the supplied zone, or in
     * the configured default zone when omitted.
     */
    public abstract zonedNow(zone?: IanaTimeZone): ZonedDateTime;

    public static now(): Instant
    {
        return getBoundClock().now();
    }

    public static today(zone?: IanaTimeZone): LocalDate
    {
        return getBoundClock().today(zone);
    }

    public static zonedNow(zone?: IanaTimeZone): ZonedDateTime
    {
        return getBoundClock().zonedNow(zone);
    }

    /**
     * Replaces the currently bound backend. The DI-resolved `Clock`
     * factory is *transient* — each `container.resolve(Clock)` reads
     * the current binding — so tests that bind before resolving see
     * the new backend at the next resolve. Already-resolved services
     * that cached their `Clock` reference are not affected; use the
     * static facade (`Clock.now()`) for code that needs to observe
     * later `bind` / `freeze` calls.
     */
    public static bind(clock: Clock): void
    {
        setBoundClock(clock);
    }

    /**
     * Freezes the framework's "now" at the supplied instant.
     * Subsequent `Clock.now()` calls (and any DI-resolved `Clock`
     * resolved AFTER this point) return the frozen value.
     */
    public static freeze(instant: Instant): void
    {
        const factory = requireFrozenClockFactory();
        Clock.bind(factory(instant));
    }

    /**
     * Advances the currently bound clock by the supplied duration.
     * Equivalent to `Clock.freeze(Clock.now().plus(durationOrFields))`,
     * accepting the same `Duration | DurationFields` shapes as every
     * point-in-time `plus` / `minus`.
     *
     * Time-only durations only — calendar units would require zone
     * context that an `Instant` doesn't carry; if you need them,
     * freeze to an explicit instant computed against a
     * `ZonedDateTime` first.
     */
    public static travel(durationOrFields: Duration | DurationFields): void
    {
        Clock.freeze(Clock.now().plus(durationOrFields));
    }

    /**
     * Restores the framework's clock to a fresh `SystemClock`. Call
     * this in `afterEach`-style hooks so freezes from one test
     * don't leak into the next.
     */
    public static restore(): void
    {
        const factory = requireDefaultClockFactory();
        Clock.bind(factory());
    }

    /**
     * Returns the currently bound backend. Useful for assertions in
     * tests that need to confirm which backend is in effect.
     */
    public static current(): Clock
    {
        return getBoundClock();
    }
}
