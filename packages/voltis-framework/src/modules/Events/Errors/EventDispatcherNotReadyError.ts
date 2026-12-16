import { EventsError } from "#voltis/modules/Events/Errors/EventsError";

/**
 * Thrown when an event is dispatched before the registration window
 * has closed: until every module's `events()` hook has run, the
 * listeners are not all known, and a dispatch would reach only some of
 * them.
 */
export class EventDispatcherNotReadyError extends EventsError
{
    public static override readonly displayName: string = "EventDispatcherNotReadyError";

    public override readonly code = "events-dispatcher-not-ready" as const;

    /** The event's class, read minification-safely. */
    public readonly eventName: string;

    public constructor(eventName: string, options?: { cause?: unknown })
    {
        super(
            `${eventName} was dispatched before every module's events() hook had run, so its listeners are ` +
            "not all registered yet. Events can be dispatched from a module's boot() onwards.",
            options
        );
        this.name = "EventDispatcherNotReadyError";
        this.eventName = eventName;
    }
}
