import { EventsError } from "#voltis/modules/Events/Errors/EventsError";

/**
 * Thrown when an event holds an object the ORM handed out — a row, an
 * entity, or a document or collection read off one — which belongs to
 * the request that read it. An event records a fact that can be read
 * outside that request: by a queued listener on a worker, or after the
 * request has ended. Refused before any listener runs, and, for an event
 * a commit releases or declares, before the commit sends any SQL.
 *
 * Names the event and the field, never a value.
 */
export class EventPayloadError extends EventsError
{
    public static override readonly displayName: string = "EventPayloadError";

    public override readonly code = "events-payload-request-owned" as const;

    /** The event's class, read minification-safely. */
    public readonly eventName: string;

    /** Where in the event the object was found, such as `user` or `lines[2].product`. */
    public readonly fieldPath: string;

    public constructor(eventName: string, fieldPath: string, options?: { cause?: unknown })
    {
        super(
            `${EventPayloadError.describeField(eventName, fieldPath)} holds an object the ORM handed out, which belongs ` +
            "to the request that read it, and an event can be read outside that request: by a queued listener, or " +
            "after the request has ended. Carry the object's id instead, or a plain copy from copyOf().",
            options
        );
        this.name = "EventPayloadError";
        this.eventName = eventName;
        this.fieldPath = fieldPath;
    }

    /**
     * The field as the event's code would name it: `OrderBookedEvent.order`,
     * or `NoteEvent[<symbol key>]` for a path that starts with a bracket.
     */
    private static describeField(eventName: string, fieldPath: string): string
    {
        return fieldPath.startsWith("[") ? `${eventName}${fieldPath}` : `${eventName}.${fieldPath}`;
    }
}
