import type { DispatchableEvent } from "#voltis/modules/Events/DispatchableEvent";
import { Listener } from "../../../../shared/Application/Listeners/Listener";
import { DeliveryJournal } from "../Services/DeliveryJournal";

// A listener that runs inside the dispatch, which records each event it
// hears.
export class RecordInlineDelivery extends Listener
{
    public async handle(event: DispatchableEvent): Promise<void>
    {
        DeliveryJournal.record("RecordInlineDelivery", event);
    }
}
