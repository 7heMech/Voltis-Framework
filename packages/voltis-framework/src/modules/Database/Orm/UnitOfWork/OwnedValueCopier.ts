import { UncopyableEntityError } from "@voltis/modules/Database/Errors/UncopyableEntityError";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { OwnedObjectLookup } from "@voltis/modules/Database/Orm/Types/OwnedObjectLookup";

/**
 * Which way a copy runs: into an object a request owns, as a value
 * assigned to it is stored, or out of the request, as `copyOf()` hands
 * one on.
 */
type CopyDirection = "in" | "out";

/**
 * Copies the values that cross the edge of an object a request owns, so
 * that nothing mutable is shared between such an object and code another
 * request can reach: an object the request owns keeps its own values,
 * and what leaves it is the caller's own.
 *
 * Plain objects, arrays, `Map`s and `Set`s are copied at any depth, a
 * value read off an owned object included, and so are bytes and a
 * `Date`; every other instance — a temporal value, a value object — is
 * kept as it is, since the framework treats those as immutable. A
 * `Map`'s keys and a `Set`'s members are kept as they are, since a
 * collection finds them by identity, and its values are copied. An
 * object met twice is copied once, so a shared reference stays shared in
 * the copy and a cycle ends. Keys are copied as JSON and structured
 * cloning copy them, the own enumerable string keys, and defined rather
 * than assigned, so a key named `__proto__` stays a key. A copy keeps its
 * source's prototype, except that a `DataView` subclass comes back a
 * plain `DataView`. A row or an entity the ORM hands out is kept
 * on the way in, after a refusal of one the calling code may not use,
 * since it is an object with an identity, not a value; on the way out a
 * row is copied through, and an entity is refused, since a copy of its
 * fields would not be the entity.
 */
export class OwnedValueCopier
{
    public static readonly displayName: string = "OwnedValueCopier";

    // %TypedArray%.prototype.slice, which copies whatever typed array it is
    // called on; Buffer overrides slice() with a view that shares memory.
    private static readonly TYPED_ARRAY_SLICE: unknown = (Object.getPrototypeOf(Uint8Array.prototype) as { readonly slice: unknown }).slice;

    private readonly direction: CopyDirection;
    private readonly lookup: OwnedObjectLookup;

    // Each object copied so far, with its copy.
    private readonly copiesBySource: Map<object, object> = new Map();

    private constructor(direction: CopyDirection, lookup: OwnedObjectLookup)
    {
        this.direction = direction;
        this.lookup = lookup;
    }

    /**
     * `value` as an object a request owns stores it: its plain objects,
     * arrays, `Map`s, `Set`s, bytes and `Date`s copied, so nothing the
     * caller keeps is the owned object's value, and the rows and entities
     * in it kept. One of
     * another request, or of one that has ended, is refused with its own
     * `RequestOwnedObjectError`.
     */
    public static copyIn<ValueType>(value: ValueType, lookup: OwnedObjectLookup): ValueType
    {
        // A copy has the shape of what it copies.
        return new OwnedValueCopier("in", lookup).copy(value) as ValueType;
    }

    /**
     * A copy of `value` with nothing of any request in it, a `Map`'s keys
     * and a `Set`'s members aside, which are kept as they are, usable
     * from any request and at any time: what `copyOf()` hands back. It
     * reads through the objects the ORM hands out, so it is made in their
     * own request, and refuses an entity loaded or built inside a live
     * request scope with `UncopyableEntityError`; an entity loaded or
     * built outside any request scope, or built in a scope that has
     * ended, is kept as it is, as any other instance is.
     */
    public static copyOut<ValueType>(value: ValueType, lookup: OwnedObjectLookup): ValueType
    {
        // A copy has the shape of what it copies.
        return new OwnedValueCopier("out", lookup).copy(value) as ValueType;
    }

    /**
     * A copy of a `Date`, of the same class, holding the same time and
     * nothing else, so a copy of a date an owned object handed out writes
     * through to nothing: cloned, since the framework constructs dates in
     * its datetime module alone.
     */
    public static copyOfDate(date: Date): Date
    {
        const dateCopy = structuredClone(date);
        const prototype = Object.getPrototypeOf(date) as object | null;

        if (prototype !== Date.prototype)
        {
            Object.setPrototypeOf(dateCopy, prototype);
        }

        return dateCopy;
    }

    /**
     * A copy of a typed array or a `DataView`, of the same kind. Through
     * `%TypedArray%.prototype.slice`, which copies, never `Buffer`'s own
     * `slice()`, which shares memory with the original.
     */
    public static copyOfBytes(view: ArrayBufferView): ArrayBufferView
    {
        if (view instanceof DataView)
        {
            return new DataView(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength));
        }

        return (OwnedValueCopier.TYPED_ARRAY_SLICE as (this: ArrayBufferView) => ArrayBufferView).call(view);
    }

    private copy(value: unknown): unknown
    {
        if (typeof value !== "object" || value === null)
        {
            return value;
        }

        const copyMadeBefore = this.copiesBySource.get(value);

        if (copyMadeBefore !== undefined)
        {
            return copyMadeBefore;
        }

        if (this.lookup.ownershipOf(value) === "object")
        {
            return this.copyOwnedObject(value);
        }

        if (ArrayBuffer.isView(value))
        {
            return this.remember(value, OwnedValueCopier.copyOfBytes(value));
        }

        if (value instanceof ArrayBuffer)
        {
            return this.remember(value, value.slice(0));
        }

        if (value instanceof Date)
        {
            return this.remember(value, OwnedValueCopier.copyOfDate(value));
        }

        const prototype = Object.getPrototypeOf(value) as object | null;

        if (Array.isArray(value))
        {
            return this.copyArray(value, prototype);
        }

        if (value instanceof Map)
        {
            return this.copyMap(value, prototype);
        }

        if (value instanceof Set)
        {
            return this.copySet(value, prototype);
        }

        if (prototype === Object.prototype || prototype === null)
        {
            return this.copyPlainObject(value, prototype);
        }

        return value;
    }

    /**
     * A row or an entity the ORM hands out: kept on the way in, once the
     * calling code may use it; on the way out, a row is copied through as
     * a plain object, and an entity is refused.
     */
    private copyOwnedObject(ownedObject: object): unknown
    {
        if (this.direction === "in")
        {
            this.lookup.requireUsable(ownedObject);

            return ownedObject;
        }

        const entityName = PersistedSubject.classNameOf(ownedObject);

        if (entityName !== null)
        {
            throw new UncopyableEntityError(entityName);
        }

        return this.copyPlainObject(ownedObject, Object.getPrototypeOf(ownedObject) as object | null);
    }

    private copyArray(source: readonly unknown[], prototype: object | null): unknown[]
    {
        const arrayCopy = new Array<unknown>(source.length);

        if (prototype !== Array.prototype)
        {
            Object.setPrototypeOf(arrayCopy, prototype);
        }

        // Remembered before its elements are copied, so an element that
        // refers back to the array ends at its copy.
        this.remember(source, arrayCopy);
        this.copyPropertiesInto(source, arrayCopy);

        return arrayCopy;
    }

    /**
     * A `Map` of the same class, its keys kept and its values copied;
     * read through iteration, which a `Map` a request owns answers too.
     */
    private copyMap(source: ReadonlyMap<unknown, unknown>, prototype: object | null): Map<unknown, unknown>
    {
        const mapCopy = new Map<unknown, unknown>();

        if (prototype !== Map.prototype)
        {
            Object.setPrototypeOf(mapCopy, prototype);
        }

        this.remember(source, mapCopy);

        for (const [key, entryValue] of source)
        {
            Map.prototype.set.call(mapCopy, key, this.copy(entryValue));
        }

        return mapCopy;
    }

    /** A `Set` of the same class, holding the same members. */
    private copySet(source: ReadonlySet<unknown>, prototype: object | null): Set<unknown>
    {
        const setCopy = new Set<unknown>();

        if (prototype !== Set.prototype)
        {
            Object.setPrototypeOf(setCopy, prototype);
        }

        this.remember(source, setCopy);

        for (const member of source)
        {
            Set.prototype.add.call(setCopy, member);
        }

        return setCopy;
    }

    private copyPlainObject(source: object, prototype: object | null): object
    {
        const objectCopy = Object.create(prototype) as object;

        this.remember(source, objectCopy);
        this.copyPropertiesInto(source, objectCopy);

        return objectCopy;
    }

    private remember<CopyType extends object>(source: object, copy: CopyType): CopyType
    {
        this.copiesBySource.set(source, copy);

        return copy;
    }

    private copyPropertiesInto(source: object, copy: object): void
    {
        for (const key of Object.keys(source))
        {
            Object.defineProperty(copy, key, {
                value: this.copy((source as Readonly<Record<string, unknown>>)[key]),
                writable: true,
                enumerable: true,
                configurable: true,
            });
        }
    }
}
