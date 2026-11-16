import { PlainDataError } from "@voltis/modules/Utilities/PlainDataCodec/Errors/PlainDataError";
import type { PlainDataCodecOptions } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataCodecOptions";
import type { PlainDataEncodingWalk } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataEncodingWalk";
import type { PlainDataExtension } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataExtension";
import type { PlainDataRefusalReason } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataRefusalReason";
import type { PlainDataRestoration } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataRestoration";
import type { PlainDataValue } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataValue";

/**
 * The boundary data crosses on its way into a JSON store and back: a
 * queue, a session, a cache. It decides what counts as plain data.
 *
 * `encode()` allows plain data, and whatever an extension carries as
 * tagged text, and refuses, naming where and why, anything a JSON store
 * could not hold or would change on the way back, with one harmless
 * exception: `-0` comes back as `0`. It refuses what a `jsonb` column
 * would refuse or alter, such as a NUL character or an own `__proto__`
 * key, so a mistake shows wherever the data is checked, never first at
 * the database.
 *
 * The result is a value rather than JSON text, because text bound to a
 * `jsonb` column is stored as a JSON string.
 *
 * `decode()` takes parsed data, since a `jsonb` read arrives parsed, and
 * has the extensions rebuild what they tagged. It refuses an own
 * `__proto__` key and a `constructor.prototype` shape, as `encode()`
 * does, since stored data comes from outside the process, so the plain
 * objects it builds can never be given a prototype by the data.
 *
 * Every object `decode()` builds has its keys in sorted order, by code
 * unit, at every depth, so data reads back in one order whatever stored
 * it: a `jsonb` column reorders keys, shortest first, while an in-memory
 * store keeps them as written. Keys that read as array indexes, such as
 * `"2"` and `"10"`, still come first, in numeric order, since a
 * JavaScript object always orders them so.
 *
 * It imports nothing outside this module. A module whose own classes
 * should travel, or must never travel, says so through a
 * `PlainDataExtension`.
 */
export class PlainDataCodec
{
    public static readonly displayName: string = "PlainDataCodec";

    /** What a refusal's path starts with when a call names no root. */
    public static readonly DEFAULT_ROOT_PATH: string = "value";

    private static readonly TAG_KEY: string = "$voltis";

    private static readonly VALUE_KEY: string = "value";

    /**
     * Past this the database's own parser, or this walk's stack, would
     * give out. A mechanical edge, not a judgement on what is reasonable.
     */
    private static readonly MAXIMUM_NESTING_DEPTH: number = 512;

    private static readonly SIMPLE_KEY_PATTERN: RegExp = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

    /** An array index as JavaScript writes one: `0`, or digits with no leading zero. */
    private static readonly ARRAY_INDEX_PATTERN: RegExp = /^(0|[1-9][0-9]*)$/u;

    /** Encodes `value` as plain data, or throws `PlainDataError`. */
    public static encode(value: unknown, options: PlainDataCodecOptions = {}): PlainDataValue
    {
        return PlainDataCodec.encodeValue(
            value,
            options.rootPath ?? PlainDataCodec.DEFAULT_ROOT_PATH,
            { extensions: options.extensions ?? [], ancestors: new Set() },
            0
        );
    }

    /**
     * An object's own properties, encoded as a plain object's would be,
     * whatever the object's class: the rules for a value apply to each
     * property. For an object whose class is carried some other way, such
     * as an event queued for a listener.
     */
    public static encodeOwnProperties(value: object, options: PlainDataCodecOptions = {}): PlainDataValue
    {
        const walk: PlainDataEncodingWalk = { extensions: options.extensions ?? [], ancestors: new Set([value]) };

        return PlainDataCodec.encodePropertiesOf(value, options.rootPath ?? PlainDataCodec.DEFAULT_ROOT_PATH, walk, 0);
    }

    /** Decodes what `encode()` or `encodeOwnProperties()` gave, or throws `PlainDataError`. */
    public static decode(value: unknown, options: PlainDataCodecOptions = {}): unknown
    {
        return PlainDataCodec.decodeValue(value, options.rootPath ?? PlainDataCodec.DEFAULT_ROOT_PATH, options.extensions ?? []);
    }

    private static encodeValue(value: unknown, path: string, walk: PlainDataEncodingWalk, depth: number): PlainDataValue
    {
        switch (typeof value)
        {
            case "string":
                PlainDataCodec.requireStorableText(value, path);

                return value;
            case "boolean":
                return value;
            case "number":
                return Number.isFinite(value) ? value : PlainDataCodec.refuse(path, "not-finite");
            case "undefined":
                return PlainDataCodec.refuse(path, "undefined");
            case "bigint":
                return PlainDataCodec.refuse(path, "bigint");
            case "function":
                return PlainDataCodec.refuse(path, "function");
            case "symbol":
                return PlainDataCodec.refuse(path, "symbol");
            case "object":
                return value === null ? null : PlainDataCodec.encodeObject(value, path, walk, depth);
        }
    }

    private static encodeObject(value: object, path: string, walk: PlainDataEncodingWalk, depth: number): PlainDataValue
    {
        // Asked first: an extension may refuse an object that nothing else
        // may read, and every check below reads the object.
        for (const extension of walk.extensions)
        {
            const claim = extension.claim(value);

            if (claim.outcome === "refused")
            {
                throw new PlainDataError(path, "extension", {
                    extensionReason: claim.reason,
                    extensionDescription: claim.description,
                });
            }

            if (claim.outcome === "tagged")
            {
                return { [PlainDataCodec.TAG_KEY]: claim.tag, [PlainDataCodec.VALUE_KEY]: claim.text };
            }
        }

        if (value instanceof Date)
        {
            return PlainDataCodec.refuse(path, "date");
        }

        if (value instanceof Map || value instanceof Set)
        {
            return PlainDataCodec.refuse(path, "collection");
        }

        if (walk.ancestors.has(value))
        {
            return PlainDataCodec.refuse(path, "cycle");
        }

        if (depth >= PlainDataCodec.MAXIMUM_NESTING_DEPTH)
        {
            return PlainDataCodec.refuse(path, "too-deep");
        }

        walk.ancestors.add(value);

        const encoded = Array.isArray(value)
            ? PlainDataCodec.encodeArray(value, path, walk, depth)
            : PlainDataCodec.encodePlainObject(value, path, walk, depth);

        walk.ancestors.delete(value);

        return encoded;
    }

    /**
     * An array is carried as its elements alone, so anything else it holds
     * is refused rather than dropped: a hole, a property of its own beside
     * its elements, a symbol key, and an element that is a getter, which is
     * never run.
     */
    private static encodeArray(value: readonly unknown[], path: string, walk: PlainDataEncodingWalk, depth: number): PlainDataValue
    {
        if (Object.getOwnPropertySymbols(value).length > 0)
        {
            return PlainDataCodec.refuse(path, "symbol-key");
        }

        if (Object.keys(value).some((key) => PlainDataCodec.isArrayIndexBelow(key, value.length) === false))
        {
            return PlainDataCodec.refuse(path, "array-property");
        }

        const encoded: PlainDataValue[] = [];

        for (let index = 0; index < value.length; index += 1)
        {
            const descriptor = Object.getOwnPropertyDescriptor(value, index);

            if (descriptor === undefined)
            {
                return PlainDataCodec.refuse(`${path}[${index}]`, "sparse-array");
            }

            if (Object.hasOwn(descriptor, "value") === false)
            {
                return PlainDataCodec.refuse(`${path}[${index}]`, "accessor");
            }

            encoded.push(PlainDataCodec.encodeValue(descriptor.value, `${path}[${index}]`, walk, depth + 1));
        }

        return encoded;
    }

    /** Whether `key` names one of an array's elements: an index written as JavaScript writes one, below `length`. */
    private static isArrayIndexBelow(key: string, length: number): boolean
    {
        return PlainDataCodec.ARRAY_INDEX_PATTERN.test(key) && Number(key) < length;
    }

    private static encodePlainObject(value: object, path: string, walk: PlainDataEncodingWalk, depth: number): PlainDataValue
    {
        const prototype: unknown = Object.getPrototypeOf(value);

        if (prototype !== Object.prototype && prototype !== null)
        {
            return PlainDataCodec.refuse(path, "class-instance");
        }

        return PlainDataCodec.encodePropertiesOf(value, path, walk, depth);
    }

    /**
     * An object's own properties as a plain object, whatever its
     * prototype.
     */
    private static encodePropertiesOf(value: object, path: string, walk: PlainDataEncodingWalk, depth: number): PlainDataValue
    {
        if (Object.getOwnPropertySymbols(value).length > 0)
        {
            return PlainDataCodec.refuse(path, "symbol-key");
        }

        if (PlainDataCodec.hasDangerousKey(value))
        {
            return PlainDataCodec.refuse(path, "dangerous-key");
        }

        const encoded: Record<string, PlainDataValue> = {};

        for (const key of Object.keys(value))
        {
            const keyPath = PlainDataCodec.pathOfKey(path, key);

            PlainDataCodec.requireStorableText(key, keyPath);

            if (key === PlainDataCodec.TAG_KEY)
            {
                return PlainDataCodec.refuse(keyPath, "reserved-key");
            }

            const descriptor = Object.getOwnPropertyDescriptor(value, key);

            if (descriptor === undefined || Object.hasOwn(descriptor, "value") === false)
            {
                return PlainDataCodec.refuse(keyPath, "accessor");
            }

            encoded[key] = PlainDataCodec.encodeValue(descriptor.value, keyPath, walk, depth + 1);
        }

        return encoded;
    }

    private static requireStorableText(text: string, path: string): void
    {
        if (text.isWellFormed() === false)
        {
            PlainDataCodec.refuse(path, "lone-surrogate");
        }

        if (text.includes("\u0000"))
        {
            PlainDataCodec.refuse(path, "nul");
        }
    }

    /**
     * The two shapes `PrototypeSafeJson` acts on: reading such a document
     * back would strip them, and a merge of one could change a prototype.
     */
    private static hasDangerousKey(value: object): boolean
    {
        if (Object.hasOwn(value, "__proto__"))
        {
            return true;
        }

        if (Object.hasOwn(value, "constructor") === false)
        {
            return false;
        }

        const constructorValue: unknown = Reflect.get(value, "constructor");

        return typeof constructorValue === "object"
            && constructorValue !== null
            && Object.hasOwn(constructorValue, "prototype");
    }

    /**
     * A key that is not a plain name may be data, so it never reaches a
     * message.
     */
    private static pathOfKey(path: string, key: string): string
    {
        return PlainDataCodec.SIMPLE_KEY_PATTERN.test(key) ? `${path}.${key}` : `${path}[<key>]`;
    }

    private static refuse(path: string, reason: PlainDataRefusalReason): never
    {
        throw new PlainDataError(path, reason);
    }

    private static decodeValue(value: unknown, path: string, extensions: readonly PlainDataExtension[]): unknown
    {
        if (Array.isArray(value))
        {
            return value.map((element, index) => PlainDataCodec.decodeValue(element, `${path}[${index}]`, extensions));
        }

        if (typeof value !== "object" || value === null)
        {
            return value;
        }

        if (Object.hasOwn(value, PlainDataCodec.TAG_KEY))
        {
            return PlainDataCodec.decodeTagged(value, path, extensions);
        }

        // Stored data comes from outside the process, and `encode()` never
        // writes these shapes, so data holding one was written by other
        // code or edited by hand: it is refused, never rebuilt.
        if (PlainDataCodec.hasDangerousKey(value))
        {
            return PlainDataCodec.refuse(path, "dangerous-key");
        }

        const decoded: Record<string, unknown> = {};
        const entriesInKeyOrder = Object.entries(value).toSorted(([firstKey], [secondKey]) =>
            (firstKey < secondKey ? -1 : firstKey > secondKey ? 1 : 0)
        );

        // No key here is `__proto__`, the one an assignment would treat
        // as the prototype rather than as data, since it was refused above.
        for (const [key, element] of entriesInKeyOrder)
        {
            decoded[key] = PlainDataCodec.decodeValue(element, PlainDataCodec.pathOfKey(path, key), extensions);
        }

        return decoded;
    }

    private static decodeTagged(value: object, path: string, extensions: readonly PlainDataExtension[]): unknown
    {
        const tag: unknown = Reflect.get(value, PlainDataCodec.TAG_KEY);
        const text: unknown = Reflect.get(value, PlainDataCodec.VALUE_KEY);

        if (typeof text !== "string")
        {
            return PlainDataCodec.refuse(path, "malformed-tagged-value");
        }

        if (typeof tag !== "string")
        {
            return PlainDataCodec.refuse(path, "unknown-tag");
        }

        for (const extension of extensions)
        {
            const restoration = PlainDataCodec.restoreThrough(extension, tag, text, path);

            if (restoration.outcome === "restored")
            {
                return restoration.value;
            }
        }

        return PlainDataCodec.refuse(path, "unknown-tag");
    }

    private static restoreThrough(extension: PlainDataExtension, tag: string, text: string, path: string): PlainDataRestoration
    {
        try
        {
            return extension.restore(tag, text);
        }
        catch (restoreFailure)
        {
            throw new PlainDataError(path, "malformed-tagged-value", { cause: restoreFailure });
        }
    }
}
