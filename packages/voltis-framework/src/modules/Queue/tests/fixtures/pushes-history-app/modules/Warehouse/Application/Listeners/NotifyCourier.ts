import { Duration } from "#voltis/modules/DateTime/Duration";
import { Listener } from "#voltis/modules/Application/Listener";
import type { ParcelDispatchedEvent } from "../Events/ParcelDispatchedEvent";

// A queued listener whose class names the queue its deliveries go on, a
// delay before a worker may take one, and its own attempts.
export class NotifyCourier extends Listener
{
    public static override readonly queued: boolean = true;

    public static override readonly queue: string = "couriers";

    public static override readonly delay: Duration = Duration.ofMinutes(15);

    public static override readonly maxAttempts: number = 2;

    public async handle(_event: ParcelDispatchedEvent): Promise<void>
    {
        // Never run: the suites over this tree only store its deliveries.
    }
}
