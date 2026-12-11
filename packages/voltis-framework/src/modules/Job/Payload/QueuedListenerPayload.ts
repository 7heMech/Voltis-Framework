import { JobPayloadError } from "#voltis/modules/Job/Errors/JobPayloadError";
import { JobProtocol } from "#voltis/modules/Job/JobProtocol";
import { JobPayloadCodec } from "#voltis/modules/Job/Payload/JobPayloadCodec";
import type { JobPayloadValue } from "#voltis/modules/Job/Types/JobPayloadValue";
import type { QueuedEventDelivery } from "#voltis/modules/Job/Types/QueuedEventDelivery";

/**
 * The form an event takes on the queue, for one delivery to a queued
 * listener: the class key a worker finds its class again by, and its own
 * fields, `eventId` and `occurredAt` among them, encoded by the rules a
 * job's payload follows. So an event holding a class instance, such as a
 * value object, or an object the ORM handed out, is refused at the
 * dispatch, naming the event and the field.
 *
 * On a worker the event is rebuilt from its class's prototype and its
 * fields, without its constructor running: its methods and getters work,
 * and a `#private` field, which no encoding can reach, is not there.
 */
export class QueuedListenerPayload
{
    public static readonly displayName: string = "QueuedListenerPayload";

    private static readonly EVENT_CLASS_KEY: string = "event";

    private static readonly FIELDS_KEY: string = "fields";

    /** `eventName`, the event's class name, starts every path a refusal names. */
    public static encode(event: object, eventClassKey: string, eventName: string): JobPayloadValue
    {
        return {
            [QueuedListenerPayload.EVENT_CLASS_KEY]: eventClassKey,
            [QueuedListenerPayload.FIELDS_KEY]: JobPayloadCodec.encodeOwnFields(event, eventName),
        };
    }

    /**
     * Reads a stored delivery back. It comes from a row, so its shape is
     * checked: anything but a class key and an object of fields is
     * refused as `malformed-event`.
     */
    public static decode(value: unknown): QueuedEventDelivery
    {
        if (typeof value !== "object" || value === null || Array.isArray(value))
        {
            throw new JobPayloadError("event", "malformed-event", "listener");
        }

        const eventClassKey: unknown = Object.hasOwn(value, QueuedListenerPayload.EVENT_CLASS_KEY)
            ? Reflect.get(value, QueuedListenerPayload.EVENT_CLASS_KEY)
            : undefined;
        const fields: unknown = Object.hasOwn(value, QueuedListenerPayload.FIELDS_KEY)
            ? Reflect.get(value, QueuedListenerPayload.FIELDS_KEY)
            : undefined;

        if (typeof eventClassKey !== "string"
            || typeof fields !== "object"
            || fields === null
            || Array.isArray(fields))
        {
            throw new JobPayloadError("event", "malformed-event", "listener");
        }

        return {
            eventClassKey: eventClassKey,
            fields: JobPayloadCodec.decodeFields(fields, JobProtocol.jobNameOf(eventClassKey)) as Record<string, unknown>,
        };
    }

    /**
     * The event, rebuilt over its class's prototype with each field
     * defined as a class field is, so no setter on the prototype runs and
     * no constructor is called.
     */
    public static rebuild(eventPrototype: object, fields: QueuedEventDelivery["fields"]): object
    {
        const event: object = Object.create(eventPrototype);

        for (const [fieldName, fieldValue] of Object.entries(fields))
        {
            Object.defineProperty(event, fieldName, {
                value: fieldValue,
                writable: true,
                enumerable: true,
                configurable: true,
            });
        }

        return event;
    }
}
