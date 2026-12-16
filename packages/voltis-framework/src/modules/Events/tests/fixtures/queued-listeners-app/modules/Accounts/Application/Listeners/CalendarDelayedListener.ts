import { Duration } from "#voltis/modules/DateTime/Duration";
import type { AccountOpenedEvent } from "../Events/AccountOpenedEvent";
import { Listener } from "../../../../shared/Application/Listeners/Listener";

// A queued listener whose delay is in months, a calendar unit with no
// fixed length, which the queue refuses, so its registration fails the
// boot.
export class CalendarDelayedListener extends Listener
{
    public static override readonly queued: boolean = true;

    public static override readonly delay: Duration = Duration.ofMonths(1);

    public async handle(_event: AccountOpenedEvent): Promise<void>
    {
        // Never runs: its registration is refused.
    }
}
