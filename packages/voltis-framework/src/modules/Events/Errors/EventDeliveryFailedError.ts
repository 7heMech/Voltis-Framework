import { EventsError } from "@voltis/modules/Events/Errors/EventsError";

/**
 * Thrown when a listener fails while an event is delivered through
 * `CommittedEventDelivery`, after its commit has stood — a released
 * domain event, or an event declared on a commit or a transaction.
 *
 * The message names the listener, the event and the listener's own
 * failure, since a log line is often all there is to go on; `cause`
 * holds the listener's error itself. An event dispatched with
 * `dispatch()` is never wrapped: its listener's error is rethrown as
 * it is.
 */
export class EventDeliveryFailedError extends EventsError
{
    public static override readonly displayName: string = "EventDeliveryFailedError";

    public override readonly code = "events-delivery-failed" as const;

    /** The event's class, read minification-safely. */
    public readonly eventName: string;

    /** The listener that failed: its class, or where a closure was registered. */
    public readonly listenerDescription: string;

    public constructor(eventName: string, listenerDescription: string, failureDescription: string, options?: { cause?: unknown })
    {
        super(
            `${listenerDescription} failed handling ${eventName} after its commit had stood: ${failureDescription}`,
            options
        );
        this.name = "EventDeliveryFailedError";
        this.eventName = eventName;
        this.listenerDescription = listenerDescription;
    }
}
