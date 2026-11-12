import { RequestOwnedObjectMarker } from "@voltis/modules/Database/Orm/UnitOfWork/RequestOwnedObjectMarker";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "@voltis/modules/DateTime/LocalTime";
import { IsoPrecision } from "@voltis/modules/DateTime/Types/IsoPrecision";
import { JobPayloadError } from "@voltis/modules/Job/Errors/JobPayloadError";
import type { JobPayloadRefusalReason } from "@voltis/modules/Job/Types/JobPayloadRefusalReason";
import type { JobPayloadValue } from "@voltis/modules/Job/Types/JobPayloadValue";
import type { QueuedWorkKind } from "@voltis/modules/Job/Types/QueuedWorkKind";

/**
 * One encoding walk's state: what carries the value, which a refusal
 * names, and the objects being encoded around the current one, so a
 * cycle is found.
 */
type EncodingWalk = {
    readonly kind: QueuedWorkKind;
    readonly ancestors: Set<object>;
};

/**
 * The boundary a job's data crosses: what a job is queued with, and what
 * it reads back on a worker, perhaps days later in another process.
 *
 * `encode()` allows plain data and temporal values, and refuses, naming
 * where and why, anything a queue could not store or would change on the
 * way back, with one harmless exception: `-0` comes back as `0`. It
 * refuses what the database would refuse or alter, such as a NUL
 * character or an own `__proto__` key, so a mistake shows under the sync
 * driver in development, never first in production.
 *
 * The result is a value rather than JSON text, because text bound to a
 * `jsonb` column is stored as a JSON string. A temporal value travels as
 * a tagged object, with an explicit precision, because `toJSON()` follows
 * the `datetime.iso.precision` setting.
 *
 * `decode()` takes parsed data, since a `jsonb` read arrives parsed, and
 * rebuilds the temporal values. It refuses an own `__proto__` key and a
 * `constructor.prototype` shape, as `encode()` does, since stored data
 * comes from outside the process, so the plain objects it builds can never
 * be given a prototype by the data.
 *
 * Every object `decode()` builds has its keys in sorted order, by code
 * unit, at every depth, so a job and a queued listener read their data in
 * one order whichever driver carried it: a `jsonb` column reorders keys,
 * shortest first, while the sync driver keeps them as written. Keys that
 * read as array indexes, such as `"2"` and `"10"`, still come first, in
 * numeric order, since a JavaScript object always orders them so.
 *
 * An event queued for a listener crosses the same boundary, through
 * `encodeOwnFields()` and `decodeFields()`, with its refusals naming the
 * event rather than a payload.
 */
export class JobPayloadCodec
{
    public static readonly displayName: string = "JobPayloadCodec";

    private static readonly TAG_KEY: string = "$voltis";

    private static readonly VALUE_KEY: string = "value";

    /**
     * Past this the database's own parser, or this walk's stack, would
     * give out. A mechanical edge, not a judgement on what is reasonable.
     */
    private static readonly MAXIMUM_NESTING_DEPTH: number = 512;

    private static readonly SIMPLE_KEY_PATTERN: RegExp = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

    public static encode(payload: unknown): JobPayloadValue
    {
        return JobPayloadCodec.encodeValue(payload, "payload", { kind: "job", ancestors: new Set() }, 0);
    }

    public static decode(value: unknown): unknown
    {
        return JobPayloadCodec.decodeValue(value, "payload", "job");
    }

    /**
     * An event's own fields, encoded as a plain object would be, the
     * event's class aside: the rules a payload follows apply to each
     * field. `rootPath`, the event's name, starts every path a refusal
     * names, such as `UserRegisteredEvent.user`.
     */
    public static encodeOwnFields(event: object, rootPath: string): JobPayloadValue
    {
        const walk: EncodingWalk = { kind: "listener", ancestors: new Set([event]) };

        return JobPayloadCodec.encodeOwnProperties(event, rootPath, walk, 0);
    }

    /** An event's fields, decoded from what `encodeOwnFields()` gave. */
    public static decodeFields(value: unknown, rootPath: string): unknown
    {
        return JobPayloadCodec.decodeValue(value, rootPath, "listener");
    }

    private static encodeValue(value: unknown, path: string, walk: EncodingWalk, depth: number): JobPayloadValue
    {
        switch (typeof value)
        {
            case "string":
                JobPayloadCodec.requireStorableText(value, path, walk.kind);

                return value;
            case "boolean":
                return value;
            case "number":
                return Number.isFinite(value) ? value : JobPayloadCodec.refuse(path, "not-finite", walk.kind);
            case "undefined":
                return JobPayloadCodec.refuse(path, "undefined", walk.kind);
            case "bigint":
                return JobPayloadCodec.refuse(path, "bigint", walk.kind);
            case "function":
                return JobPayloadCodec.refuse(path, "function", walk.kind);
            case "symbol":
                return JobPayloadCodec.refuse(path, "symbol", walk.kind);
            case "object":
                return value === null ? null : JobPayloadCodec.encodeObject(value, path, walk, depth);
        }
    }

    private static encodeObject(value: object, path: string, walk: EncodingWalk, depth: number): JobPayloadValue
    {
        // Checked first: nothing else may read an object the ORM handed
        // out, whose every other read could refuse. Held in a boolean
        // because the marker's type guard would narrow `value` away below.
        const isRequestOwned: boolean = RequestOwnedObjectMarker.marks(value);

        if (isRequestOwned)
        {
            return JobPayloadCodec.refuse(path, "request-owned", walk.kind);
        }

        const temporalValue = JobPayloadCodec.encodeTemporal(value);

        if (temporalValue !== null)
        {
            return temporalValue;
        }

        if (value instanceof Date)
        {
            return JobPayloadCodec.refuse(path, "date", walk.kind);
        }

        if (value instanceof Map || value instanceof Set)
        {
            return JobPayloadCodec.refuse(path, "collection", walk.kind);
        }

        if (walk.ancestors.has(value))
        {
            return JobPayloadCodec.refuse(path, "cycle", walk.kind);
        }

        if (depth >= JobPayloadCodec.MAXIMUM_NESTING_DEPTH)
        {
            return JobPayloadCodec.refuse(path, "too-deep", walk.kind);
        }

        walk.ancestors.add(value);

        const encoded = Array.isArray(value)
            ? JobPayloadCodec.encodeArray(value, path, walk, depth)
            : JobPayloadCodec.encodePlainObject(value, path, walk, depth);

        walk.ancestors.delete(value);

        return encoded;
    }

    private static encodeArray(value: readonly unknown[], path: string, walk: EncodingWalk, depth: number): JobPayloadValue
    {
        const encoded: JobPayloadValue[] = [];

        for (let index = 0; index < value.length; index += 1)
        {
            if (Object.hasOwn(value, index) === false)
            {
                return JobPayloadCodec.refuse(`${path}[${index}]`, "sparse-array", walk.kind);
            }

            encoded.push(JobPayloadCodec.encodeValue(value[index], `${path}[${index}]`, walk, depth + 1));
        }

        return encoded;
    }

    private static encodePlainObject(value: object, path: string, walk: EncodingWalk, depth: number): JobPayloadValue
    {
        const prototype: unknown = Object.getPrototypeOf(value);

        if (prototype !== Object.prototype && prototype !== null)
        {
            return JobPayloadCodec.refuse(path, "class-instance", walk.kind);
        }

        return JobPayloadCodec.encodeOwnProperties(value, path, walk, depth);
    }

    /**
     * An object's own properties as a plain object, whatever its
     * prototype: a plain object's, or an event's fields.
     */
    private static encodeOwnProperties(value: object, path: string, walk: EncodingWalk, depth: number): JobPayloadValue
    {
        if (Object.getOwnPropertySymbols(value).length > 0)
        {
            return JobPayloadCodec.refuse(path, "symbol-key", walk.kind);
        }

        if (JobPayloadCodec.hasDangerousKey(value))
        {
            return JobPayloadCodec.refuse(path, "dangerous-key", walk.kind);
        }

        const encoded: Record<string, JobPayloadValue> = {};

        for (const key of Object.keys(value))
        {
            const keyPath = JobPayloadCodec.pathOfKey(path, key);

            JobPayloadCodec.requireStorableText(key, keyPath, walk.kind);

            if (key === JobPayloadCodec.TAG_KEY)
            {
                return JobPayloadCodec.refuse(keyPath, "reserved-key", walk.kind);
            }

            const descriptor = Object.getOwnPropertyDescriptor(value, key);

            if (descriptor === undefined || Object.hasOwn(descriptor, "value") === false)
            {
                return JobPayloadCodec.refuse(keyPath, "accessor", walk.kind);
            }

            encoded[key] = JobPayloadCodec.encodeValue(descriptor.value, keyPath, walk, depth + 1);
        }

        return encoded;
    }

    private static encodeTemporal(value: object): JobPayloadValue
    {
        if (value instanceof Instant)
        {
            return JobPayloadCodec.tagged("instant", value.toIso({ precision: IsoPrecision.Milliseconds }));
        }

        if (value instanceof LocalDateTime)
        {
            return JobPayloadCodec.tagged("local-date-time", value.toIso({ precision: IsoPrecision.Milliseconds }));
        }

        if (value instanceof LocalDate)
        {
            return JobPayloadCodec.tagged("local-date", value.toIso());
        }

        if (value instanceof LocalTime)
        {
            return JobPayloadCodec.tagged("local-time", value.toIso({ precision: IsoPrecision.Milliseconds }));
        }

        return null;
    }

    private static tagged(tag: string, text: string): JobPayloadValue
    {
        return { [JobPayloadCodec.TAG_KEY]: tag, [JobPayloadCodec.VALUE_KEY]: text };
    }

    private static requireStorableText(text: string, path: string, kind: QueuedWorkKind): void
    {
        if (text.isWellFormed() === false)
        {
            JobPayloadCodec.refuse(path, "lone-surrogate", kind);
        }

        if (text.includes("\u0000"))
        {
            JobPayloadCodec.refuse(path, "nul", kind);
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
        return JobPayloadCodec.SIMPLE_KEY_PATTERN.test(key) ? `${path}.${key}` : `${path}[<key>]`;
    }

    private static refuse(path: string, reason: JobPayloadRefusalReason, kind: QueuedWorkKind): never
    {
        throw new JobPayloadError(path, reason, kind);
    }

    private static decodeValue(value: unknown, path: string, kind: QueuedWorkKind): unknown
    {
        if (Array.isArray(value))
        {
            return value.map((element, index) => JobPayloadCodec.decodeValue(element, `${path}[${index}]`, kind));
        }

        if (typeof value !== "object" || value === null)
        {
            return value;
        }

        if (Object.hasOwn(value, JobPayloadCodec.TAG_KEY))
        {
            return JobPayloadCodec.decodeTagged(value, path, kind);
        }

        // Stored data comes from outside the process, and `encode()` never
        // writes these shapes, so data holding one was written by other
        // code or edited by hand: it is refused, never rebuilt.
        if (JobPayloadCodec.hasDangerousKey(value))
        {
            return JobPayloadCodec.refuse(path, "dangerous-key", kind);
        }

        const decoded: Record<string, unknown> = {};
        const entriesInKeyOrder = Object.entries(value).toSorted(([firstKey], [secondKey]) =>
            (firstKey < secondKey ? -1 : firstKey > secondKey ? 1 : 0)
        );

        // No key here is `__proto__`, the one an assignment would treat
        // as the prototype rather than as data, since it was refused above.
        for (const [key, element] of entriesInKeyOrder)
        {
            decoded[key] = JobPayloadCodec.decodeValue(element, JobPayloadCodec.pathOfKey(path, key), kind);
        }

        return decoded;
    }

    private static decodeTagged(value: object, path: string, kind: QueuedWorkKind): unknown
    {
        const tag: unknown = Reflect.get(value, JobPayloadCodec.TAG_KEY);
        const text: unknown = Reflect.get(value, JobPayloadCodec.VALUE_KEY);

        if (typeof text !== "string")
        {
            return JobPayloadCodec.refuse(path, "malformed-temporal", kind);
        }

        try
        {
            switch (tag)
            {
                case "instant":
                    return Instant.fromIso(text);
                case "local-date-time":
                    return LocalDateTime.parse(text);
                case "local-date":
                    return LocalDate.parse(text);
                case "local-time":
                    return LocalTime.parse(text);
            }
        }
        catch (parseFailure)
        {
            throw new JobPayloadError(path, "malformed-temporal", kind, { cause: parseFailure });
        }

        return JobPayloadCodec.refuse(path, "unknown-tag", kind);
    }
}
