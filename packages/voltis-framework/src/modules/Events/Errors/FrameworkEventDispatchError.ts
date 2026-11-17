import { EventsError } from "@voltis/modules/Events/Errors/EventsError";

/**
 * Thrown when application code hands a framework event to the event
 * system: dispatched by hand, declared on a commit or a transaction, or
 * recorded on an aggregate as a domain event. Only the framework module
 * that owns a framework event dispatches it, so its listeners can trust
 * that what it reports happened.
 */
export class FrameworkEventDispatchError extends EventsError
{
    public static override readonly displayName: string = "FrameworkEventDispatchError";

    public override readonly code = "events-framework-event-dispatch" as const;

    /** The framework event's class, read minification-safely. */
    public readonly eventName: string;

    public constructor(eventName: string, options?: { cause?: unknown })
    {
        super(
            `${eventName} is a framework event, so application code cannot dispatch it: only the framework module ` +
            "that owns it does, when the thing it reports has happened. Listen to it in a module's events() hook. " +
            "To tell listeners about something your own code did, dispatch an application event of your own.",
            options
        );
        this.name = "FrameworkEventDispatchError";
        this.eventName = eventName;
    }
}
