import { Clock } from "@voltis/modules/DateTime/Clock";
import type { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import type { IanaTimeZone } from "@voltis/modules/DateTime/Types/IanaTimeZone";

/**
 * Returns today's calendar date in the supplied zone (or in the
 * configured default zone when omitted) via the framework's bound
 * `Clock`. Equivalent to `Clock.today(zone)`.
 */
export function today(zone?: IanaTimeZone): LocalDate
{
    return Clock.today(zone);
}
