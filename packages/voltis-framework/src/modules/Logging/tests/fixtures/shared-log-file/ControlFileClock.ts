import { Clock } from "#voltis/modules/DateTime/Clock";
import { Instant } from "#voltis/modules/DateTime/Instant";
import type { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import type { IanaTimeZone } from "#voltis/modules/DateTime/Types/IanaTimeZone";
import type { ZonedDateTime } from "#voltis/modules/DateTime/ZonedDateTime";
import { SharedLogControl } from "#voltis/modules/Logging/tests/fixtures/shared-log-file/SharedLogControl";

/**
 * A framework clock that reads the instant the control file holds, on
 * every call, so every writer the test starts crosses midnight at once.
 */
export class ControlFileClock extends Clock
{
    private static readonly UTC_ZONE: IanaTimeZone = "UTC" as IanaTimeZone;

    public constructor(private readonly controlPath: string)
    {
        super();
    }

    public override now(): Instant
    {
        return Instant.fromIso(SharedLogControl.read(this.controlPath).now);
    }

    public override today(zone?: IanaTimeZone): LocalDate
    {
        return this.now().atZone(zone ?? ControlFileClock.UTC_ZONE).date;
    }

    public override zonedNow(zone?: IanaTimeZone): ZonedDateTime
    {
        return this.now().atZone(zone ?? ControlFileClock.UTC_ZONE);
    }
}
