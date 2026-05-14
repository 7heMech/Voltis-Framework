import { Clock } from "@voltis/modules/DateTime/Clock";
import type { Duration } from "@voltis/modules/DateTime/Duration";
import { resolveDefaultZone } from "@voltis/modules/DateTime/Internal/DefaultZoneResolver";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import type { IanaTimeZone } from "@voltis/modules/DateTime/Types/IanaTimeZone";
import { ZonedDateTime } from "@voltis/modules/DateTime/ZonedDateTime";

/**
 * Test `Clock` backend that wraps another `Clock` and adds a fixed
 * offset to its readings. Useful for tests that need a "skewed" but
 * still-running clock — e.g. simulating an event-source service that
 * is permanently five minutes behind, or fast-forwarding the
 * framework's clock by a fixed amount while leaving its progression
 * intact.
 *
 * Unlike `FrozenClock`, an `OffsetClock` advances naturally with the
 * underlying base clock; only the value returned by `now()` is
 * shifted.
 */
export class OffsetClock extends Clock
{
    public static override readonly displayName: string = "OffsetClock";

    private readonly baseClock: Clock;
    private readonly offset: Duration;

    public constructor(baseClock: Clock, offset: Duration)
    {
        super();
        this.baseClock = baseClock;
        this.offset = offset;
    }

    public override now(): Instant
    {
        return this.baseClock.now().plus(this.offset);
    }

    public override today(zone?: IanaTimeZone): LocalDate
    {
        const effectiveZone = zone ?? resolveDefaultZone();
        return this.now().atZone(effectiveZone).date;
    }

    public override zonedNow(zone?: IanaTimeZone): ZonedDateTime
    {
        const effectiveZone = zone ?? resolveDefaultZone();
        return this.now().atZone(effectiveZone);
    }
}
