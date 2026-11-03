import { EventsError } from "@voltis/modules/Events/Errors/EventsError";

/**
 * Thrown when a domain event is released a second time. A commit
 * releases each domain event it takes once; a second release would run
 * its listeners twice for one fact.
 */
export class DomainEventAlreadyReleasedError extends EventsError
{
    public static override readonly displayName: string = "DomainEventAlreadyReleasedError";

    public override readonly code = "events-domain-event-already-released" as const;

    /** The domain event's class, read minification-safely. */
    public readonly eventName: string;

    public constructor(eventName: string, options?: { cause?: unknown })
    {
        super(
            `This ${eventName} has already been released by a commit; a domain event's listeners run once, ` +
            "for the commit that wrote its aggregate.",
            options
        );
        this.name = "DomainEventAlreadyReleasedError";
        this.eventName = eventName;
    }
}
