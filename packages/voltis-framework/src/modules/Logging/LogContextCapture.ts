/**
 * Captures a log call's context at the call, so the record carries the
 * values as they were when the line was logged, not as they are when
 * the queue drains: plain objects and arrays are copied, at every
 * depth, with a cycle copied once; everything else — an `Error`, a
 * datetime primitive, a `Map`, a class instance — travels by
 * reference, since copying it would lose what it is.
 *
 * An object a request owns — a row or an entity the ORM handed out,
 * which refuses a read outside its request — is captured as a plain
 * copy of its own enumerable properties, read here while the request
 * runs, so formatting the record later, in another request's turn or
 * after this one has ended, reads nothing from it. The marker is the
 * one the Database module's `RequestOwnedObjectMarker` defines, read
 * through the same `Symbol.for` key since Logging imports nothing from
 * Database.
 */
export class LogContextCapture
{
    public static readonly displayName: string = "LogContextCapture";

    private static readonly REQUEST_OWNED_MARKER: unique symbol = Symbol.for("voltis.framework.RequestOwnedObject.marker");

    public static capture(context: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>>
    {
        return LogContextCapture.copyValue(context, new Map()) as Readonly<Record<string, unknown>>;
    }

    private static copyValue(value: unknown, copiesMade: Map<object, unknown>): unknown
    {
        if (typeof value !== "object" || value === null)
        {
            return value;
        }

        const existingCopy = copiesMade.get(value);

        if (existingCopy !== undefined)
        {
            return existingCopy;
        }

        if (Array.isArray(value))
        {
            const arrayCopy: unknown[] = [];

            copiesMade.set(value, arrayCopy);

            for (const element of value)
            {
                arrayCopy.push(LogContextCapture.copyValue(element, copiesMade));
            }

            return arrayCopy;
        }

        if (LogContextCapture.isPlainObject(value) || LogContextCapture.REQUEST_OWNED_MARKER in value)
        {
            const objectCopy: Record<string, unknown> = {};

            copiesMade.set(value, objectCopy);

            for (const [key, propertyValue] of Object.entries(value))
            {
                objectCopy[key] = LogContextCapture.copyValue(propertyValue, copiesMade);
            }

            return objectCopy;
        }

        return value;
    }

    private static isPlainObject(value: object): boolean
    {
        const prototype: unknown = Object.getPrototypeOf(value);

        return prototype === Object.prototype || prototype === null;
    }
}
