import { EventsError } from "@voltis/modules/Events/Errors/EventsError";

/**
 * Thrown when something that is not an event is dispatched, or
 * declared on a commit or a transaction: an event is an instance of a
 * class extending `DispatchableEvent`, through `ApplicationEvent`.
 */
export class InvalidEventError extends EventsError
{
    public static override readonly displayName: string = "InvalidEventError";

    public override readonly code = "events-invalid-event" as const;

    /** What was passed instead, by kind — never its value. */
    public readonly receivedKind: string;

    public constructor(receivedKind: string, options?: { cause?: unknown })
    {
        super(
            `Only an event can be dispatched, and this was ${receivedKind}. An event is an instance of a class ` +
            "extending the app's shared ApplicationEvent base.",
            options
        );
        this.name = "InvalidEventError";
        this.receivedKind = receivedKind;
    }
}
