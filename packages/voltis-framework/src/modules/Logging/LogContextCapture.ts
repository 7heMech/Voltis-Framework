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
 * copy of its own enumerable properties, a `Map` or a `Set` as a copy
 * of its entries, read here while the request runs, so formatting the
 * record later, in another request's turn or after this one has
 * ended, reads nothing from it. One the calling code may not read is
 * captured as the placeholder that names it, as `console.log` prints
 * it, an owned array included, so a log call never throws for it. A
 * class instance that holds an owned object through its own enumerable
 * properties, such as a page of rows or a `Result` holding a row, is
 * captured as a plain copy of those properties too, since the
 * formatters read them when they write the record. An `Error` is kept
 * whatever it holds: the formatters read only its name,
 * message, stack and cause. The keys are the ones the Database module's
 * `RequestOwnedObjectMarker` defines, read through the same `Symbol.for`
 * keys since Logging imports nothing from Database.
 */
export class LogContextCapture
{
    public static readonly displayName: string = "LogContextCapture";

    private static readonly REQUEST_OWNED_MARKER: unique symbol = Symbol.for("voltis.framework.RequestOwnedObject.marker");

    private static readonly REQUEST_OWNED_REFUSAL: unique symbol = Symbol.for("voltis.framework.RequestOwnedObject.refusal");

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

        // Asked before an array is copied, since an array a request owns
        // refuses its elements where the calling code may not read it.
        if (LogContextCapture.REQUEST_OWNED_MARKER in value)
        {
            const refusalPlaceholder: unknown = Reflect.get(value, LogContextCapture.REQUEST_OWNED_REFUSAL);

            if (typeof refusalPlaceholder === "string")
            {
                return refusalPlaceholder;
            }

            if (value instanceof Map || value instanceof Set)
            {
                return LogContextCapture.copyCollection(value, copiesMade);
            }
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

        if (
            LogContextCapture.isPlainObject(value)
            || LogContextCapture.REQUEST_OWNED_MARKER in value
            || LogContextCapture.holdsRequestOwnedObject(value, new Set())
        )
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

    /**
     * A `Map` or a `Set` a request owns, as a plain one: a `Map`'s values
     * copied as the context's other values are, its keys and a `Set`'s
     * members kept, since they are how the collection is looked up.
     */
    private static copyCollection(collection: Map<unknown, unknown> | Set<unknown>, copiesMade: Map<object, unknown>): unknown
    {
        if (collection instanceof Set)
        {
            const setCopy = new Set<unknown>(collection);

            copiesMade.set(collection, setCopy);

            return setCopy;
        }

        const mapCopy = new Map<unknown, unknown>();

        copiesMade.set(collection, mapCopy);

        for (const [key, entryValue] of collection)
        {
            mapCopy.set(key, LogContextCapture.copyValue(entryValue, copiesMade));
        }

        return mapCopy;
    }

    /**
     * Whether an object reaches one a request owns through its own
     * enumerable properties, at any depth. An `Error` never does, as the
     * formatters read none of its own properties; the marker answers
     * without the owning request's check, so asking never reads a value.
     */
    private static holdsRequestOwnedObject(value: object, visitedObjects: Set<object>): boolean
    {
        if (value instanceof Error || visitedObjects.has(value))
        {
            return false;
        }

        visitedObjects.add(value);

        for (const propertyValue of Object.values(value))
        {
            if (typeof propertyValue !== "object" || propertyValue === null)
            {
                continue;
            }

            if (LogContextCapture.REQUEST_OWNED_MARKER in propertyValue || LogContextCapture.holdsRequestOwnedObject(propertyValue, visitedObjects))
            {
                return true;
            }
        }

        return false;
    }

    private static isPlainObject(value: object): boolean
    {
        const prototype: unknown = Object.getPrototypeOf(value);

        return prototype === Object.prototype || prototype === null;
    }
}
