import { EventsError } from "@voltis/modules/Events/Errors/EventsError";

/**
 * Thrown when a domain event reaches a queued listener registered for
 * a class the event extends, such as `DispatchableEvent` itself. A
 * domain event stays inside its module, and the id of the aggregate
 * that recorded it would not survive the queue, so it is never queued.
 * Refused before any of the event's listeners runs. A queued listener
 * registered for a domain event's own class is refused at boot instead.
 */
export class QueuedDomainEventError extends EventsError
{
    public static override readonly displayName: string = "QueuedDomainEventError";

    public override readonly code = "events-queued-domain-event" as const;

    /** The domain event's class, read minification-safely. */
    public readonly eventName: string;

    /** The queued listener it reached, read minification-safely. */
    public readonly listenerName: string;

    public constructor(eventName: string, listenerName: string, options?: { cause?: unknown })
    {
        super(
            `${eventName} is a domain event, and it reached ${listenerName}, a queued listener registered for a class ` +
            "it extends. A domain event stays inside its module and is never queued. Register the queued listener " +
            "for an application event, and publish the domain event as one.",
            options
        );
        this.name = "QueuedDomainEventError";
        this.eventName = eventName;
        this.listenerName = listenerName;
    }
}
