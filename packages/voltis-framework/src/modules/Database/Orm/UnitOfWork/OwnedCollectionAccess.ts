/** A collection's method, as the collection's prototype defines it. */
type CollectionMethod = (this: unknown, ...methodArguments: unknown[]) => unknown;

/** What one entry of a collection is handed out as, for an iterator over it. */
type IteratedEntryHandOut = (entry: unknown) => unknown;

/**
 * What a `Map` or a `Set` a request owns answers through its proxy. A
 * collection keeps its entries in internal slots, which a proxy does not
 * have, so every method is run on the collection itself — after the
 * ownership check, made again on every call, so a method or an iterator
 * taken from the collection and kept is refused outside the request like
 * the collection itself. A method that hands back the collection hands
 * back its proxy, so a chained `set()` or `add()` stays owned.
 *
 * A `Map`'s values are values: one read out — through `get()`, an
 * iterator or `forEach()` — is handed out as any value read off an owned
 * object is, and one put in with `Map`'s own `set()` is stored as a
 * copy, while a subclass's own methods run on the collection as they
 * are written. A `Map`'s keys and a `Set`'s members are kept as they are,
 * in and out, since a collection finds them by identity, and a copy
 * would never be found again: keys and members are primitives, entities
 * or immutable values.
 */
export class OwnedCollectionAccess
{
    public static readonly displayName: string = "OwnedCollectionAccess";

    // The prototype the engine's own iterators share, so an iterator handed
    // out keeps the iterator helpers a collection's own would have.
    private static readonly ITERATOR_PROTOTYPE: object = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())) as object;

    private readonly collection: Map<unknown, unknown> | Set<unknown>;
    private readonly proxy: object;
    private readonly requireUsable: () => void;
    private readonly handOut: (value: unknown) => unknown;
    private readonly takeIn: (value: unknown) => unknown;

    // Each method handed out so far, so one read twice is the same function.
    private readonly methodsByProperty: Map<PropertyKey, CollectionMethod> = new Map();

    public constructor(
        collection: Map<unknown, unknown> | Set<unknown>,
        proxy: object,
        requireUsable: () => void,
        handOut: (value: unknown) => unknown,
        takeIn: (value: unknown) => unknown
    )
    {
        this.collection = collection;
        this.proxy = proxy;
        this.requireUsable = requireUsable;
        this.handOut = handOut;
        this.takeIn = takeIn;
    }

    /**
     * The member `property` names, once the calling code may use the
     * collection: an accessor such as `size` read from the collection
     * itself, a method as one that checks the calling code on each call,
     * and anything else as a value read off an owned object.
     */
    public memberNamed(property: PropertyKey): unknown
    {
        const member: unknown = Reflect.get(this.collection, property, this.collection);

        if (typeof member !== "function" || property === "constructor")
        {
            return this.handOut(member);
        }

        const methodHandedOutBefore = this.methodsByProperty.get(property);

        if (methodHandedOutBefore !== undefined)
        {
            return methodHandedOutBefore;
        }

        const method = this.checkedMethodFor(member as CollectionMethod);

        this.methodsByProperty.set(property, method);

        return method;
    }

    private checkedMethodFor(member: CollectionMethod): CollectionMethod
    {
        const collection = this.collection;
        const handOutValue: IteratedEntryHandOut = (entry) => this.handOut(entry);
        const keptAsItIs: IteratedEntryHandOut = (entry) => entry;
        const handOutMapEntry: IteratedEntryHandOut = (entry) =>
        {
            const [key, entryValue] = entry as [unknown, unknown];

            return [key, this.handOut(entryValue)];
        };

        if (collection instanceof Map && member === Map.prototype.set)
        {
            return (key: unknown, entryValue: unknown): unknown =>
            {
                this.requireUsable();
                Map.prototype.set.call(collection, key, this.takeIn(entryValue));

                return this.proxy;
            };
        }

        if (member === Map.prototype.forEach || member === Set.prototype.forEach)
        {
            return (callback: unknown, thisArgument?: unknown): undefined =>
            {
                this.requireUsable();
                this.runForEach(callback, thisArgument);

                return undefined;
            };
        }

        if (member === Map.prototype.entries)
        {
            return this.checkedIterationOf(member, handOutMapEntry);
        }

        if (member === Map.prototype.values)
        {
            return this.checkedIterationOf(member, handOutValue);
        }

        if (member === Map.prototype.keys || member === Set.prototype.values || member === Set.prototype.entries)
        {
            return this.checkedIterationOf(member, keptAsItIs);
        }

        return (...methodArguments: unknown[]): unknown =>
        {
            this.requireUsable();

            // The collection itself comes back as its proxy: the hand-out
            // finds the proxy this request made for it.
            return this.handOut(Reflect.apply(member, collection, methodArguments));
        };
    }

    private runForEach(callback: unknown, thisArgument: unknown): void
    {
        if (typeof callback !== "function")
        {
            throw new TypeError("forEach() takes a function to call for each entry.");
        }

        const handsOutValues = this.collection instanceof Map;

        for (const [key, entryValue] of this.collection.entries())
        {
            Reflect.apply(callback, thisArgument, [handsOutValues ? this.handOut(entryValue) : entryValue, key, this.proxy]);
        }
    }

    /**
     * A method that hands back an iterator over the collection: the
     * iterator checks the calling code on each step, and hands each entry
     * out as `handOutEntry` says.
     */
    private checkedIterationOf(member: CollectionMethod, handOutEntry: IteratedEntryHandOut): CollectionMethod
    {
        return (): unknown =>
        {
            this.requireUsable();

            const iterator = Reflect.apply(member, this.collection, []) as Iterator<unknown>;
            const requireUsable = (): void => this.requireUsable();

            return Object.setPrototypeOf({
                next: function(): IteratorResult<unknown>
                {
                    requireUsable();

                    const step = iterator.next();

                    return step.done === true ? step : { done: false, value: handOutEntry(step.value) };
                },
            }, OwnedCollectionAccess.ITERATOR_PROTOTYPE) as unknown;
        };
    }
}
