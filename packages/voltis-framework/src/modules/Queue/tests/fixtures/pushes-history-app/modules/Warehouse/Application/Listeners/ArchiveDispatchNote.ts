import { Listener } from "#voltis/modules/Application/Listener";
import type { ParcelDispatchedEvent } from "../Events/ParcelDispatchedEvent";

// A queued listener whose deliveries go on the 'archived' queue
// connection, on another database connection than the default one's,
// with every other option left to config/queue.ts.
export class ArchiveDispatchNote extends Listener
{
    public static override readonly queued: boolean = true;

    public static override readonly connection: string = "archived";

    public async handle(_event: ParcelDispatchedEvent): Promise<void>
    {
        // Never run: the suites over this tree only store its deliveries.
    }
}
