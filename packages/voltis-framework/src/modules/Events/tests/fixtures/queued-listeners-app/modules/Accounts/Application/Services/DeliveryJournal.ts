import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import type { RequestScopeFrame } from "#voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { DispatchableEvent } from "#voltis/modules/Events/DispatchableEvent";

/** One event a fixture listener heard, with the frame it ran in. */
export type JournalledDelivery = {
    readonly listenerName: string;
    readonly event: DispatchableEvent;
    readonly frame: RequestScopeFrame | null;
};

// Where the fixture's listeners record each event they hear, in the order
// they heard them. A suite clears it before each case.
export class DeliveryJournal
{
    private static readonly recordedDeliveries: JournalledDelivery[] = [];

    public static record(listenerName: string, event: DispatchableEvent): void
    {
        DeliveryJournal.recordedDeliveries.push({
            listenerName: listenerName,
            event: event,
            frame: RequestScope.currentFrame(),
        });
    }

    public static deliveries(): readonly JournalledDelivery[]
    {
        return [...DeliveryJournal.recordedDeliveries];
    }

    public static listenerNames(): readonly string[]
    {
        return DeliveryJournal.recordedDeliveries.map((delivery) => delivery.listenerName);
    }

    public static clear(): void
    {
        DeliveryJournal.recordedDeliveries.length = 0;
    }
}
