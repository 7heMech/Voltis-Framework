import { EventsError } from "#voltis/modules/Events/Errors/EventsError";

/**
 * Thrown when an event is dispatched after the Events module's
 * shutdown hook has closed the dispatcher. Shutdown callbacks and the
 * modules' own shutdown hooks run before it and may still dispatch.
 */
export class EventDispatcherClosedError extends EventsError
{
    public static override readonly displayName: string = "EventDispatcherClosedError";

    public override readonly code = "events-dispatcher-closed" as const;

    /** The event's class, read minification-safely. */
    public readonly eventName: string;

    public constructor(eventName: string, options?: { cause?: unknown })
    {
        super(
            `${eventName} was dispatched after the application shut its event dispatcher down. ` +
            "Shutdown callbacks and modules' shutdown() hooks run before the dispatcher closes, and may " +
            "dispatch; work that outlives them may not.",
            options
        );
        this.name = "EventDispatcherClosedError";
        this.eventName = eventName;
    }
}
