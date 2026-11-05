import { DomainModelError } from "@voltis/modules/Domain/Errors/DomainModelError";

/**
 * Thrown by `DomainEvent.getAggregateId()` before the event has been
 * released: an event learns the id of the aggregate that recorded it
 * when the commit that writes the aggregate releases it, so the id is
 * there in a listener, and not on an event the aggregate still holds.
 */
export class DomainEventNotReleasedError extends DomainModelError
{
    public static override readonly displayName: string = "DomainEventNotReleasedError";

    public override readonly code = "domain-event-not-released" as const;

    /** The event's class, read minification-safely. */
    public readonly eventName: string;

    public constructor(eventName: string, options?: { cause?: unknown })
    {
        super(
            `${eventName} has no aggregate id yet: a domain event is given the id of the aggregate that recorded ` +
            "it when the commit that writes that aggregate releases it. Read getAggregateId() in a listener of the " +
            "event, not on an event the aggregate still holds or one pulled with pullDomainEvents().",
            options
        );
        this.name = "DomainEventNotReleasedError";
        this.eventName = eventName;
    }
}
