import { Clock } from "#voltis/modules/DateTime/Clock";
import { resolveDefaultZone } from "#voltis/modules/DateTime/Internal/DefaultZoneResolver";
import { registerFrozenClockFactory } from "#voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import type { IanaTimeZone } from "#voltis/modules/DateTime/Types/IanaTimeZone";
import { ZonedDateTime } from "#voltis/modules/DateTime/ZonedDateTime";

/**
 * Test `Clock` backend that always returns a single fixed instant.
 * Used by `Clock.freeze(instant)` and directly available for tests
 * that need finer control over which subset of clock methods is
 * frozen.
 *
 * Side effect: registers itself as the frozen-clock factory on
 * `GlobalClockAccessor` at module load, enabling
 * `Clock.freeze(instant)` to construct a `FrozenClock` without
 * needing a direct value import from `Clock.ts` (which would create
 * a circular dependency).
 */
export class FrozenClock extends Clock
{
    public static override readonly displayName: string = "FrozenClock";

    private readonly frozenInstant: Instant;

    public constructor(instant: Instant)
    {
        super();
        this.frozenInstant = instant;
    }

    public override now(): Instant
    {
        return this.frozenInstant;
    }

    public override today(zone?: IanaTimeZone): LocalDate
    {
        const effectiveZone = zone ?? resolveDefaultZone();
        return this.frozenInstant.atZone(effectiveZone).date;
    }

    public override zonedNow(zone?: IanaTimeZone): ZonedDateTime
    {
        const effectiveZone = zone ?? resolveDefaultZone();
        return this.frozenInstant.atZone(effectiveZone);
    }
}

registerFrozenClockFactory((instant: Instant) => new FrozenClock(instant));
