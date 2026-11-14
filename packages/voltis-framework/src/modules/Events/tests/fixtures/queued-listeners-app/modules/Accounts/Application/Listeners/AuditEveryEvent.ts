import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";
import { Listener } from "../../../../shared/Application/Listeners/Listener";
import { DeliveryJournal } from "../Services/DeliveryJournal";

// A queued listener a case registers for the root of every event, so
// both application events and domain events reach it.
export class AuditEveryEvent extends Listener
{
    public static override readonly queued: boolean = true;

    public async handle(event: DispatchableEvent): Promise<void>
    {
        DeliveryJournal.record("AuditEveryEvent", event);
    }
}
