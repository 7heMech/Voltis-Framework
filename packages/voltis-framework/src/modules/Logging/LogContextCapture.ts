import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";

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
 * as it is unless it holds an owned object through its own enumerable
 * properties, its `cause` or an `AggregateError`'s `errors`, all of which
 * the formatters write: then it is captured as a copy of itself, of the
 * same class, with its name, message, stack and log details, and those
 * values copied as the context's other values are. The keys are the ones the Database module's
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

    /**
     * The value as the record keeps it. An object that throws as it is read
     * here (a revoked proxy, a getter, a hostile thrown value) is kept as a
     * placeholder naming the failure, so a log call never throws, even
     * from the code handling another failure.
     */
    private static copyValue(value: unknown, copiesMade: Map<object, unknown>): unknown
    {
        if (typeof value !== "object" || value === null)
        {
            return value;
        }

        try
        {
            return LogContextCapture.copyObject(value, copiesMade);
        }
        catch (readFailure)
        {
            return `[Unreadable: ${ThrownValueDescriber.textOf(readFailure)}]`;
        }
    }

    private static copyObject(value: object, copiesMade: Map<object, unknown>): unknown
    {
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

        if (value instanceof Error)
        {
            return LogContextCapture.holdsRequestOwnedObject(value, new Set())
                ? LogContextCapture.copyError(value, copiesMade)
                : value;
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
     * An error that holds an object a request owns, as a copy read now: of
     * the same class, with every own property the error has, its hidden
     * ones (its stack, its log details) as they are, and its enumerable
     * ones, its `cause` and an `AggregateError`'s `errors` copied as the
     * context's other values are.
     */
    private static copyError(error: Error, copiesMade: Map<object, unknown>): Error
    {
        const errorCopy = Object.create(Object.getPrototypeOf(error) as object) as Error;

        copiesMade.set(error, errorCopy);

        for (const propertyKey of Reflect.ownKeys(error))
        {
            const propertyDescriptor = Object.getOwnPropertyDescriptor(error, propertyKey);

            if (propertyDescriptor === undefined)
            {
                continue;
            }

            if ("value" in propertyDescriptor && LogContextCapture.isWrittenByFormatters(propertyKey, propertyDescriptor))
            {
                propertyDescriptor.value = LogContextCapture.copyValue(propertyDescriptor.value, copiesMade);
            }

            Object.defineProperty(errorCopy, propertyKey, propertyDescriptor);
        }

        return errorCopy;
    }

    /** Whether the formatters write an error's own property: an enumerable one, its `cause` or its gathered `errors`. */
    private static isWrittenByFormatters(propertyKey: string | symbol, propertyDescriptor: PropertyDescriptor): boolean
    {
        return propertyDescriptor.enumerable === true || propertyKey === "cause" || propertyKey === "errors";
    }

    /**
     * Whether an object reaches one a request owns through the values the
     * formatters write of it, at any depth: its own enumerable properties,
     * and an error's `cause` and gathered `errors` besides. The marker
     * answers without the owning request's check, so asking never reads a
     * value.
     */
    private static holdsRequestOwnedObject(value: object, visitedObjects: Set<object>): boolean
    {
        if (visitedObjects.has(value))
        {
            return false;
        }

        visitedObjects.add(value);

        for (const propertyValue of LogContextCapture.valuesWrittenByFormatters(value))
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

    /**
     * The object's own enumerable property values, and an error's `cause`
     * and gathered `errors`, read from their descriptors so no getter runs
     * at the log call.
     */
    private static valuesWrittenByFormatters(value: object): unknown[]
    {
        const ownValues: unknown[] = Object.values(value);

        if (value instanceof Error)
        {
            const causeDescriptor = Object.getOwnPropertyDescriptor(value, "cause");
            const errorsDescriptor = Object.getOwnPropertyDescriptor(value, "errors");

            if (causeDescriptor !== undefined && "value" in causeDescriptor)
            {
                ownValues.push(causeDescriptor.value);
            }

            if (errorsDescriptor !== undefined && "value" in errorsDescriptor && Array.isArray(errorsDescriptor.value))
            {
                ownValues.push(...(errorsDescriptor.value as unknown[]));
            }
        }

        return ownValues;
    }

    private static isPlainObject(value: object): boolean
    {
        const prototype: unknown = Object.getPrototypeOf(value);

        return prototype === Object.prototype || prototype === null;
    }
}
