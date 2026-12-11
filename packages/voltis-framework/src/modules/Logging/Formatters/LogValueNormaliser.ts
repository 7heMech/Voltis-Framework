import { Instant } from "#voltis/modules/DateTime/Instant";
import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { ErrorLogDetails } from "#voltis/modules/Logging/ErrorLogDetails";
import { StackFrameParser } from "#voltis/modules/Logging/Formatters/StackFrameParser";

/** A value as a log writes it: one of JSON's own kinds, at any depth. */
export type NormalisedLogValue =
    | null
    | boolean
    | number
    | string
    | readonly NormalisedLogValue[]
    | NormalisedLogRecord;

/** An object as a log writes it, each property a normalised value. */
export type NormalisedLogRecord = { readonly [key: string]: NormalisedLogValue };

/**
 * An error as a log writes it. `properties` holds its log details (see
 * `ErrorLogDetails`) and is left out when it has none; `cause` is left out
 * when the error has none; `errors` holds the errors an `AggregateError`
 * gathers.
 */
export type SerialisedException = {
    readonly name: string;
    readonly message: string;
    readonly properties?: NormalisedLogRecord;
    readonly stack: readonly string[];
    readonly cause?: SerialisedException;
    readonly errors?: readonly SerialisedException[];
};

/**
 * Turns any value into what a log writes for it, so whatever a log call is
 * given reaches the log, readable: nothing is dropped, nothing is written
 * as an empty object or as `null` when it was something else, and no value
 * makes the record fail. The logger writes each record's values through
 * this class once, before any transport receives it, and both formatters
 * write what it handed back, the JSON formatter as JSON and the pretty
 * formatter inline, so a value reads the same in either.
 *
 * Each kind of value has one form:
 *
 * - a string, a boolean, `null` and a finite number are written as they
 *   are; `NaN`, `Infinity` and `-Infinity` as `[NaN]`, `[Infinity]` and
 *   `[-Infinity]`; `undefined` as `[undefined]`; a `bigint` as its decimal
 *   digits; a symbol as `Symbol(description)`;
 * - a function as `[Function: name]`, a class as `[Class: Name]`, each
 *   without the name when it has none (a minified build shortens names; a
 *   static `displayName` is read first);
 * - a `Date` as its ISO text, or `[Invalid Date]`; a `RegExp` as its
 *   source; any other object with a `toJSON()` method (a datetime
 *   primitive, a `URL`) as what that returns, written by these same rules;
 * - an array as its items; a plain object as its own enumerable
 *   properties, symbol-keyed ones under `Symbol(description)`; a class
 *   instance the same, with its class name first, under `@class`;
 * - a `Map` as `@class` and its `entries`, each a key and a value; a `Set`
 *   as `@class` and its `values`; a typed array or a `Buffer` as `@class`,
 *   its `length` and its `values`; an `ArrayBuffer` or a `DataView` as
 *   `@class` and its `byteLength`; a `File` as `@class`, its `name`, `size`,
 *   `type` and `lastModified`, and a `Blob` as `@class`, its `size` and
 *   `type`, never their contents; a `Promise`, `WeakMap`, `WeakSet` or
 *   `WeakRef`, whose contents cannot be read, as `[Promise]` and so on;
 * - an error as a `SerialisedException`: its name, its message, its log
 *   details, its stack frames, its cause and an `AggregateError`'s errors.
 *
 * Nothing is left out without a placeholder saying so: an object that
 * contains itself is written as `[Circular: Name]` where it recurs (one
 * that only appears twice is written twice), one nested more than
 * `MAXIMUM_DEPTH` objects deep as a placeholder naming it, and the items of
 * a collection past `MAXIMUM_ITEMS_PER_COLLECTION` as a count of those not
 * shown. A value that throws when it is read (a getter, a `toJSON()`, a
 * revoked proxy) is written as `[Unreadable: …]` naming the failure, and
 * the rest of the record is still written. An object the ORM handed out
 * that the code running here may not read is written as the placeholder
 * that names it, the one `console.log` prints; the logger copies such an
 * object when it is logged, so this applies only to one that reaches
 * this class another way.
 */
export class LogValueNormaliser
{
    public static readonly displayName: string = "LogValueNormaliser";

    /** How many objects deep a value is written; one nested deeper is written as a placeholder naming it. */
    public static readonly MAXIMUM_DEPTH: number = 10;

    /** How many items of one array, object, `Map`, `Set` or typed array are written; the rest are counted. */
    public static readonly MAXIMUM_ITEMS_PER_COLLECTION: number = 1000;

    /** The key a class instance's class name is written under, first among its properties. */
    public static readonly CLASS_NAME_KEY: string = "@class";

    private static readonly REQUEST_OWNED_MARKER: unique symbol = Symbol.for("voltis.framework.RequestOwnedObject.marker");

    private static readonly REQUEST_OWNED_REFUSAL: unique symbol = Symbol.for("voltis.framework.RequestOwnedObject.refusal");

    /** An error's own fields that its `properties` never repeat, since the error is written with them already. */
    private static readonly ERROR_FIELDS_WRITTEN_SEPARATELY: ReadonlySet<string> = new Set([
        "name",
        "message",
        "stack",
        "cause",
        "errors",
    ]);

    /**
     * The hidden property every `SerialisedException` this class makes
     * carries, which tells an error as a log writes it from a plain object
     * that happens to hold the same keys. It is not enumerable, so it is
     * never written. Keyed through `Symbol.for`, so a framework bundle and
     * a workspace copy read the same one.
     */
    private static readonly SERIALISED_EXCEPTION_MARKER: unique symbol = Symbol.for("voltis.framework.LogValueNormaliser.serialisedException");

    private static readonly CIRCULAR_CAUSE: SerialisedException = LogValueNormaliser.markAsSerialisedException({
        name: "CircularCause",
        message: "[Circular cause chain detected — this error is already an ancestor in the cause chain]",
        stack: [],
    });

    /** The value as a log writes it. */
    public static normalise(value: unknown): NormalisedLogValue
    {
        return LogValueNormaliser.normaliseValue(value, []);
    }

    /** Each own enumerable property of a record, such as a log record's context, as a log writes it. */
    public static normaliseRecord(source: Readonly<Record<string, unknown>>): NormalisedLogRecord
    {
        try
        {
            return LogValueNormaliser.writeProperties(source, [source], LogValueNormaliser.writesEveryProperty);
        }
        catch (readFailure)
        {
            return { "[unreadable]": LogValueNormaliser.unreadablePlaceholder(readFailure) };
        }
    }

    /**
     * A thrown value as a log writes it: an `Error` as its name, message,
     * log details, stack frames, cause and gathered errors, and any other
     * value as a `NonErrorThrown` whose message is the value's text.
     */
    public static normaliseThrown(thrown: unknown): SerialisedException
    {
        return LogValueNormaliser.serialiseThrownWithin(thrown, []);
    }

    /** The value as a log writes it, as text: a string as it is, anything else as its JSON. */
    public static toText(value: unknown): string
    {
        return LogValueNormaliser.textOfNormalised(LogValueNormaliser.normaliseValue(value, []));
    }

    /**
     * Whether a written value is an error as this class writes one. The
     * pretty formatter asks it of each value at the top of a record's
     * context, to show an error as a block of its own.
     */
    public static isSerialisedException(value: unknown): value is SerialisedException
    {
        return typeof value === "object"
            && value !== null
            && Reflect.get(value, LogValueNormaliser.SERIALISED_EXCEPTION_MARKER) === true;
    }

    /**
     * Marks `serialised` as an error as a log writes one, and returns it.
     * For code that builds a `SerialisedException` from another one, as
     * the secret masker does, so the copy is still recognised.
     */
    public static markAsSerialisedException(serialised: SerialisedException): SerialisedException
    {
        Object.defineProperty(serialised, LogValueNormaliser.SERIALISED_EXCEPTION_MARKER, { value: true, enumerable: false });

        return serialised;
    }

    private static normaliseValue(value: unknown, ancestors: readonly object[]): NormalisedLogValue
    {
        if (value === null || typeof value === "string" || typeof value === "boolean")
        {
            return value;
        }

        if (typeof value === "number")
        {
            return Number.isFinite(value) ? value : `[${String(value)}]`;
        }

        if (typeof value === "bigint")
        {
            return value.toString();
        }

        if (typeof value === "undefined")
        {
            return "[undefined]";
        }

        if (typeof value === "symbol")
        {
            return value.toString();
        }

        if (typeof value === "function")
        {
            return LogValueNormaliser.describeFunction(value);
        }

        return LogValueNormaliser.normaliseObject(value, ancestors);
    }

    private static normaliseObject(value: object, ancestors: readonly object[]): NormalisedLogValue
    {
        try
        {
            return LogValueNormaliser.normaliseReadableObject(value, ancestors);
        }
        catch (readFailure)
        {
            return LogValueNormaliser.unreadablePlaceholder(readFailure);
        }
    }

    private static normaliseReadableObject(value: object, ancestors: readonly object[]): NormalisedLogValue
    {
        if (LogValueNormaliser.REQUEST_OWNED_MARKER in value)
        {
            const refusalPlaceholder: unknown = Reflect.get(value, LogValueNormaliser.REQUEST_OWNED_REFUSAL);

            if (typeof refusalPlaceholder === "string")
            {
                return refusalPlaceholder;
            }
        }

        if (ancestors.includes(value))
        {
            return `[Circular: ${LogValueNormaliser.classNameOf(value)}]`;
        }

        if (ancestors.length >= LogValueNormaliser.MAXIMUM_DEPTH)
        {
            return `[Nested more than ${LogValueNormaliser.MAXIMUM_DEPTH} objects deep: ${LogValueNormaliser.classNameOf(value)}]`;
        }

        const path = [...ancestors, value];

        if (value instanceof Error)
        {
            return LogValueNormaliser.serialiseError(value, path);
        }

        if (value instanceof Date)
        {
            return Number.isNaN(value.getTime()) ? "[Invalid Date]" : value.toISOString();
        }

        if (value instanceof RegExp)
        {
            return String(value);
        }

        if (value instanceof Number || value instanceof String || value instanceof Boolean)
        {
            return LogValueNormaliser.normaliseValue(value.valueOf(), ancestors);
        }

        if (value instanceof Map)
        {
            return LogValueNormaliser.describeClassInstance(value, { entries: LogValueNormaliser.writeMapEntries(value, path) });
        }

        if (value instanceof Set)
        {
            return LogValueNormaliser.describeClassInstance(value, { values: LogValueNormaliser.writeItems(value, value.size, path) });
        }

        if (ArrayBuffer.isView(value))
        {
            return LogValueNormaliser.describeBinaryView(value, path);
        }

        if (value instanceof ArrayBuffer || value instanceof SharedArrayBuffer)
        {
            return LogValueNormaliser.describeClassInstance(value, { byteLength: value.byteLength });
        }

        if (value instanceof Blob)
        {
            return LogValueNormaliser.describeBlob(value);
        }

        if (value instanceof Promise || value instanceof WeakMap || value instanceof WeakSet || value instanceof WeakRef)
        {
            return `[${LogValueNormaliser.classNameOf(value)}]`;
        }

        const toJson: unknown = Reflect.get(value, "toJSON");

        if (typeof toJson === "function")
        {
            return LogValueNormaliser.normaliseValue(Reflect.apply(toJson, value, [""]), path);
        }

        if (Array.isArray(value))
        {
            return LogValueNormaliser.writeArrayItems(value, path);
        }

        const properties = LogValueNormaliser.writeProperties(value, path, LogValueNormaliser.writesEveryProperty);

        if (LogValueNormaliser.isPlainObject(value))
        {
            return properties;
        }

        return LogValueNormaliser.describeClassInstance(value, properties);
    }

    private static serialiseThrownWithin(thrown: unknown, ancestors: readonly object[]): SerialisedException
    {
        try
        {
            if (thrown instanceof Error)
            {
                if (ancestors.includes(thrown))
                {
                    return LogValueNormaliser.CIRCULAR_CAUSE;
                }

                if (ancestors.length >= LogValueNormaliser.MAXIMUM_DEPTH)
                {
                    return LogValueNormaliser.markAsSerialisedException({
                        name: "NestedTooDeeply",
                        message: `[Nested more than ${LogValueNormaliser.MAXIMUM_DEPTH} objects deep: ${LogValueNormaliser.classNameOf(thrown)}]`,
                        stack: [],
                    });
                }

                return LogValueNormaliser.serialiseError(thrown, [...ancestors, thrown]);
            }
        }
        catch (readFailure)
        {
            return LogValueNormaliser.markAsSerialisedException({
                name: "NonErrorThrown",
                message: LogValueNormaliser.unreadablePlaceholder(readFailure),
                stack: [],
            });
        }

        return LogValueNormaliser.markAsSerialisedException({
            name: "NonErrorThrown",
            message: LogValueNormaliser.textOfNormalised(LogValueNormaliser.normaliseValue(thrown, ancestors)),
            stack: [],
        });
    }

    /** `path` already ends with the error. */
    private static serialiseError(error: Error, path: readonly object[]): SerialisedException
    {
        const properties = LogValueNormaliser.writeErrorProperties(error, path);
        const cause = LogValueNormaliser.readCause(error, path);
        const errors = LogValueNormaliser.readGatheredErrors(error, path);

        return LogValueNormaliser.markAsSerialisedException({
            name: LogValueNormaliser.readText(() => error.name),
            message: LogValueNormaliser.readText(() => error.message),
            ...(Object.keys(properties).length > 0 ? { properties: properties } : {}),
            stack: LogValueNormaliser.readStackFrames(error),
            ...(cause !== null ? { cause: cause } : {}),
            ...(errors !== null ? { errors: errors } : {}),
        });
    }

    private static writeErrorProperties(error: Error, path: readonly object[]): NormalisedLogRecord
    {
        try
        {
            return LogValueNormaliser.writeProperties(error, path, (propertyKey) => {
                const isWrittenSeparately = typeof propertyKey === "string"
                    && LogValueNormaliser.ERROR_FIELDS_WRITTEN_SEPARATELY.has(propertyKey);

                return isWrittenSeparately === false && ErrorLogDetails.isLogged(error, propertyKey);
            });
        }
        catch (readFailure)
        {
            return { "[unreadable]": LogValueNormaliser.unreadablePlaceholder(readFailure) };
        }
    }

    private static readStackFrames(error: Error): readonly string[]
    {
        try
        {
            return StackFrameParser.framesOf(error);
        }
        catch (readFailure)
        {
            return [LogValueNormaliser.unreadablePlaceholder(readFailure)];
        }
    }

    /** The error's cause as a log writes it, or `null` when it has none (a cause of `undefined` or `null`). */
    private static readCause(error: Error, path: readonly object[]): SerialisedException | null
    {
        let cause: unknown;

        try
        {
            cause = Reflect.get(error, "cause");
        }
        catch (readFailure)
        {
            return { name: "NonErrorThrown", message: LogValueNormaliser.unreadablePlaceholder(readFailure), stack: [] };
        }

        if (cause === undefined || cause === null)
        {
            return null;
        }

        return LogValueNormaliser.serialiseThrownWithin(cause, path);
    }

    /** The errors an `AggregateError` gathers, or `null` for any other error. */
    private static readGatheredErrors(error: Error, path: readonly object[]): readonly SerialisedException[] | null
    {
        if ((error instanceof AggregateError) === false)
        {
            return null;
        }

        const gatheredErrors: unknown = Reflect.get(error, "errors");

        if (Array.isArray(gatheredErrors) === false)
        {
            return null;
        }

        const writtenErrors = gatheredErrors
            .slice(0, LogValueNormaliser.MAXIMUM_ITEMS_PER_COLLECTION)
            .map((gatheredError: unknown) => LogValueNormaliser.serialiseThrownWithin(gatheredError, path));

        const errorsNotShown = gatheredErrors.length - writtenErrors.length;

        if (errorsNotShown > 0)
        {
            writtenErrors.push({
                name: "ErrorsNotShown",
                message: LogValueNormaliser.notShownPlaceholder(errorsNotShown, "error", "errors"),
                stack: [],
            });
        }

        return writtenErrors;
    }

    /**
     * The object's own enumerable properties that `isWritten` accepts, each
     * read on its own, so a getter that throws costs only its own property.
     */
    private static writeProperties(
        source: object,
        path: readonly object[],
        isWritten: (propertyKey: string | symbol) => boolean
    ): NormalisedLogRecord
    {
        const writtenProperties: Record<string, NormalisedLogValue> = {};
        let propertiesWritten = 0;
        let propertiesNotShown = 0;

        for (const propertyKey of Reflect.ownKeys(source))
        {
            if (Object.prototype.propertyIsEnumerable.call(source, propertyKey) === false || isWritten(propertyKey) === false)
            {
                continue;
            }

            if (propertiesWritten >= LogValueNormaliser.MAXIMUM_ITEMS_PER_COLLECTION)
            {
                propertiesNotShown += 1;
                continue;
            }

            const propertyName = typeof propertyKey === "symbol" ? propertyKey.toString() : propertyKey;

            writtenProperties[propertyName] = LogValueNormaliser.readAndNormalise(() => Reflect.get(source, propertyKey), path);
            propertiesWritten += 1;
        }

        if (propertiesNotShown > 0)
        {
            writtenProperties["[more properties]"] = LogValueNormaliser.notShownPlaceholder(propertiesNotShown, "property", "properties");
        }

        return writtenProperties;
    }

    private static writeArrayItems(array: readonly unknown[], path: readonly object[]): readonly NormalisedLogValue[]
    {
        const writtenItems: NormalisedLogValue[] = [];
        const itemsShown = Math.min(array.length, LogValueNormaliser.MAXIMUM_ITEMS_PER_COLLECTION);

        for (let index = 0; index < itemsShown; index += 1)
        {
            writtenItems.push(LogValueNormaliser.readAndNormalise(() => Reflect.get(array, index), path));
        }

        LogValueNormaliser.countItemsNotShown(writtenItems, array.length);

        return writtenItems;
    }

    private static writeItems(items: Iterable<unknown>, itemCount: number, path: readonly object[]): readonly NormalisedLogValue[]
    {
        const writtenItems: NormalisedLogValue[] = [];

        for (const item of items)
        {
            if (writtenItems.length >= LogValueNormaliser.MAXIMUM_ITEMS_PER_COLLECTION)
            {
                break;
            }

            writtenItems.push(LogValueNormaliser.normaliseValue(item, path));
        }

        LogValueNormaliser.countItemsNotShown(writtenItems, itemCount);

        return writtenItems;
    }

    private static writeMapEntries(map: ReadonlyMap<unknown, unknown>, path: readonly object[]): readonly NormalisedLogValue[]
    {
        const writtenEntries: NormalisedLogValue[] = [];

        for (const [entryKey, entryValue] of map)
        {
            if (writtenEntries.length >= LogValueNormaliser.MAXIMUM_ITEMS_PER_COLLECTION)
            {
                break;
            }

            writtenEntries.push([
                LogValueNormaliser.normaliseValue(entryKey, path),
                LogValueNormaliser.normaliseValue(entryValue, path),
            ]);
        }

        LogValueNormaliser.countItemsNotShown(writtenEntries, map.size);

        return writtenEntries;
    }

    private static countItemsNotShown(writtenItems: NormalisedLogValue[], itemCount: number): void
    {
        const itemsNotShown = itemCount - writtenItems.length;

        if (itemsNotShown > 0)
        {
            writtenItems.push(LogValueNormaliser.notShownPlaceholder(itemsNotShown, "item", "items"));
        }
    }

    private static describeBinaryView(view: ArrayBufferView, path: readonly object[]): NormalisedLogValue
    {
        if (view instanceof DataView)
        {
            return LogValueNormaliser.describeClassInstance(view, { byteLength: view.byteLength });
        }

        const typedArray = view as unknown as ArrayLike<number | bigint> & Iterable<number | bigint>;

        return LogValueNormaliser.describeClassInstance(view, {
            length: typedArray.length,
            values: LogValueNormaliser.writeItems(typedArray, typedArray.length, path),
        });
    }

    /**
     * A `File` as `File` with its name, size, type and last change, a
     * `Blob` as `Blob` with its size and type: what a reader needs to know
     * which file it was, read from the getters the platform defines, never
     * its contents. Bun gives a `File` and a `Blob` one prototype, so a
     * file is told apart by having a name.
     */
    private static describeBlob(blob: Blob): NormalisedLogRecord
    {
        const name: unknown = Reflect.get(blob, "name");

        if (typeof name !== "string")
        {
            return { [LogValueNormaliser.CLASS_NAME_KEY]: "Blob", size: blob.size, type: blob.type };
        }

        const lastModified: unknown = Reflect.get(blob, "lastModified");

        return {
            [LogValueNormaliser.CLASS_NAME_KEY]: "File",
            name: name,
            size: blob.size,
            type: blob.type,
            ...(typeof lastModified === "number" && Number.isFinite(lastModified)
                ? { lastModified: Instant.fromEpochMilliseconds(lastModified).toIso({ precision: "milliseconds" }) }
                : {}),
        };
    }

    /** The class name under `@class`, then the properties given, a property named `@class` among them left out. */
    private static describeClassInstance(instance: object, properties: NormalisedLogRecord): NormalisedLogRecord
    {
        const describedInstance: Record<string, NormalisedLogValue> = {
            [LogValueNormaliser.CLASS_NAME_KEY]: LogValueNormaliser.classNameOf(instance),
        };

        for (const [propertyName, propertyValue] of Object.entries(properties))
        {
            if (propertyName !== LogValueNormaliser.CLASS_NAME_KEY)
            {
                describedInstance[propertyName] = propertyValue;
            }
        }

        return describedInstance;
    }

    private static describeFunction(target: Function): string
    {
        try
        {
            const name = readConstructorName(target);
            const isClass = /^class\b/u.test(Function.prototype.toString.call(target));
            const kind = isClass ? "Class" : "Function";

            return name === "" ? `[${kind}]` : `[${kind}: ${name}]`;
        }
        catch (readFailure)
        {
            return LogValueNormaliser.unreadablePlaceholder(readFailure);
        }
    }

    private static readAndNormalise(read: () => unknown, path: readonly object[]): NormalisedLogValue
    {
        let value: unknown;

        try
        {
            value = read();
        }
        catch (readFailure)
        {
            return LogValueNormaliser.unreadablePlaceholder(readFailure);
        }

        return LogValueNormaliser.normaliseValue(value, path);
    }

    private static readText(read: () => unknown): string
    {
        try
        {
            return String(read());
        }
        catch (readFailure)
        {
            return LogValueNormaliser.unreadablePlaceholder(readFailure);
        }
    }

    private static classNameOf(value: object): string
    {
        const prototype: unknown = Object.getPrototypeOf(value);

        if (prototype === null)
        {
            return "Object";
        }

        return readConstructorName(Reflect.get(prototype as object, "constructor"));
    }

    private static isPlainObject(value: object): boolean
    {
        const prototype: unknown = Object.getPrototypeOf(value);

        return prototype === Object.prototype || prototype === null;
    }

    private static textOfNormalised(normalised: NormalisedLogValue): string
    {
        return typeof normalised === "string" ? normalised : JSON.stringify(normalised);
    }

    private static notShownPlaceholder(countNotShown: number, singularNoun: string, pluralNoun: string): string
    {
        return `[${countNotShown} more ${countNotShown === 1 ? singularNoun : pluralNoun} not shown]`;
    }

    private static unreadablePlaceholder(readFailure: unknown): string
    {
        return `[Unreadable: ${ThrownValueDescriber.textOf(readFailure)}]`;
    }

    private static writesEveryProperty(): boolean
    {
        return true;
    }
}
