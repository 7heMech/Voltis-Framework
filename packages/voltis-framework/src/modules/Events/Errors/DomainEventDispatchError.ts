import { EventsError } from "#voltis/modules/Events/Errors/EventsError";

/**
 * Thrown when a domain event is dispatched by hand, or declared on a
 * commit or a transaction. A domain event reaches its listeners only
 * through the commit that writes its aggregate, which stamps it with
 * the aggregate's id and releases it once the write stands — so its
 * listeners always run after that commit.
 */
export class DomainEventDispatchError extends EventsError
{
    public static override readonly displayName: string = "DomainEventDispatchError";

    public override readonly code = "events-domain-event-dispatch" as const;

    /** The domain event's class, read minification-safely. */
    public readonly eventName: string;

    public constructor(eventName: string, options?: { cause?: unknown })
    {
        super(
            `${eventName} is a domain event, so it cannot be dispatched by hand. Record it on its aggregate ` +
            "with addDomainEvent(): the commit that writes the aggregate releases it once the write stands. " +
            "To tell other modules about it, publish it as an application event from the module's events() hook.",
            options
        );
        this.name = "DomainEventDispatchError";
        this.eventName = eventName;
    }
}
