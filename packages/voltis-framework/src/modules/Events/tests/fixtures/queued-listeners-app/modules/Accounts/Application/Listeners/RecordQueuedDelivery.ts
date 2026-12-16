import type { DispatchableEvent } from "#voltis/modules/Events/DispatchableEvent";
import { Listener } from "../../../../shared/Application/Listeners/Listener";
import { DeliveryJournal } from "../Services/DeliveryJournal";

// A queued listener on the default connection, which records each event
// it hears.
export class RecordQueuedDelivery extends Listener
{
    public static override readonly queued: boolean = true;

    public async handle(event: DispatchableEvent): Promise<void>
    {
        DeliveryJournal.record("RecordQueuedDelivery", event);
    }
}
