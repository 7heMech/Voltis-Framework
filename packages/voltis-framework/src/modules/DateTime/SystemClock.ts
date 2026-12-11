import { Clock } from "#voltis/modules/DateTime/Clock";
import { registerDefaultClockFactory } from "#voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import type { IanaTimeZone } from "#voltis/modules/DateTime/Types/IanaTimeZone";
import { ZonedDateTime } from "#voltis/modules/DateTime/ZonedDateTime";

/**
 * Production `Clock` backend. Reads from the underlying system clock
 * (`Date.now()` via `LuxonAdapter.currentEpochMillis`) on every call.
 *
 * Side effect: registers itself as the default-clock factory on
 * `GlobalClockAccessor` at module load. This means the first call to
 * `Clock.now()` from anywhere in the framework — even before
 * `DateTimeFrameworkModule.register()` has run — silently produces a
 * fresh `SystemClock` and uses it, rather than throwing "Clock not
 * bound." The framework module's `register()` later swaps in its own
 * `SystemClock` so the DI binding and the global slot point at the
 * same instance.
 */
export class SystemClock extends Clock
{
    public static override readonly displayName: string = "SystemClock";

    public override now(): Instant
    {
        return Instant.now();
    }

    public override today(zone?: IanaTimeZone): LocalDate
    {
        return LocalDate.today(zone);
    }

    public override zonedNow(zone?: IanaTimeZone): ZonedDateTime
    {
        return ZonedDateTime.now(zone);
    }
}

// Wire the lazy-default factory used by `getBoundClock()` when the
// accessor is asked for a `Clock` before any explicit binding.
registerDefaultClockFactory(() => new SystemClock());
