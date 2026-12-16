import type { EventPayloadInspection } from "#voltis/modules/Events/Types/EventPayloadInspection";

/**
 * One value waiting to be looked at, with where it sits in the event.
 */
type PendingValue = {
    readonly value: object;
    readonly path: string;
};

/**
 * Looks for an object the ORM handed out held anywhere inside an event —
 * a row, an entity, or a document or collection read off one — which
 * belongs to the request that read it. Such objects carry a marker
 * symbol, read here through its own `Symbol.for`, as
 * `Logging/LogContextCapture` reads it, since the Events module imports
 * nothing from Database. The marker is answered without the ownership
 * check, so looking for it never throws, from any request.
 *
 * The walk reads the event's own data properties, and goes on through
 * arrays, plain objects, class instances, errors, and the keys, values and
 * members of `Map`s and `Set`s, once per object. An error is walked as any
 * other object, so a row held in its `cause`, in an `AggregateError`'s
 * `errors`, or in a field of its own, is found. It reads data descriptors
 * only, so no getter runs. It does not go into an `ArrayBuffer` or a typed
 * array, which hold bytes, and it skips functions. It goes depth first, in
 * the order the fields are declared, so of several such objects it names
 * the one in the first field that holds one.
 *
 * It runs on the dispatch path, so it stops after
 * `MAXIMUM_VISITED_OBJECTS` objects and answers `limit-reached`: an event
 * holding a graph that large is not checked past that point, rather
 * than failing for its size.
 */
export class EventPayloadGuard
{
    public static readonly displayName: string = "EventPayloadGuard";

    /** How many objects one walk looks at, the event itself included, before it stops. */
    public static readonly MAXIMUM_VISITED_OBJECTS: number = 10_000;

    private static readonly REQUEST_OWNED_MARKER: unique symbol = Symbol.for("voltis.framework.RequestOwnedObject.marker");

    private static readonly SIMPLE_KEY_PATTERN: RegExp = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

    private static readonly ARRAY_INDEX_PATTERN: RegExp = /^(?:0|[1-9][0-9]*)$/u;

    /** Walks `event` and says what it found. */
    public static inspect(event: object): EventPayloadInspection
    {
        const visited = new Set<object>([event]);
        const pending: PendingValue[] = [];

        EventPayloadGuard.pushInOrder(pending, EventPayloadGuard.ownPropertiesOf(event, null));

        while (pending.length > 0)
        {
            const { value, path } = pending.pop() as PendingValue;

            if (visited.has(value))
            {
                continue;
            }

            if (visited.size >= EventPayloadGuard.MAXIMUM_VISITED_OBJECTS)
            {
                return { outcome: "limit-reached", visitedObjectCount: visited.size };
            }

            visited.add(value);

            if (EventPayloadGuard.REQUEST_OWNED_MARKER in value)
            {
                return { outcome: "request-owned", fieldPath: path };
            }

            EventPayloadGuard.pushInOrder(pending, EventPayloadGuard.contentsOf(value, path));
        }

        return { outcome: "clean" };
    }

    /**
     * Pushes `values` so the first of them is the next taken, keeping the
     * walk in the order the values were found.
     */
    private static pushInOrder(pending: PendingValue[], values: readonly PendingValue[]): void
    {
        for (let index = values.length - 1; index >= 0; index -= 1)
        {
            pending.push(values[index] as PendingValue);
        }
    }

    private static contentsOf(value: object, path: string): readonly PendingValue[]
    {
        if (value instanceof ArrayBuffer || ArrayBuffer.isView(value))
        {
            return [];
        }

        const contents: PendingValue[] = [];

        if (value instanceof Map)
        {
            Map.prototype.forEach.call(value, (mapValue: unknown, mapKey: unknown) =>
            {
                EventPayloadGuard.collectObject(contents, mapKey, `${path}[<map key>]`);
                EventPayloadGuard.collectObject(contents, mapValue, `${path}[<map value>]`);
            });

            return contents;
        }

        if (value instanceof Set)
        {
            Set.prototype.forEach.call(value, (member: unknown) =>
            {
                EventPayloadGuard.collectObject(contents, member, `${path}[<set member>]`);
            });

            return contents;
        }

        return EventPayloadGuard.ownPropertiesOf(value, path);
    }

    private static ownPropertiesOf(value: object, path: string | null): readonly PendingValue[]
    {
        const isArray = Array.isArray(value);
        const properties: PendingValue[] = [];

        for (const key of Reflect.ownKeys(value))
        {
            // Read off the descriptor, so a getter never runs: an accessor's
            // descriptor holds no value, and is skipped with the primitives.
            const fieldValue: unknown = Reflect.getOwnPropertyDescriptor(value, key)?.value;

            EventPayloadGuard.collectObject(properties, fieldValue, EventPayloadGuard.pathOf(path, key, isArray));
        }

        return properties;
    }

    /** Collects `value` when it is an object, the only kind that can be one the ORM handed out. */
    private static collectObject(collected: PendingValue[], value: unknown, path: string): void
    {
        if (typeof value === "object" && value !== null)
        {
            collected.push({ value: value, path: path });
        }
    }

    /**
     * A key that is not a plain name or an index may be data, so it never
     * reaches a message.
     */
    private static pathOf(path: string | null, key: string | symbol, isArrayIndex: boolean): string
    {
        if (typeof key === "symbol")
        {
            return `${path ?? ""}[<symbol key>]`;
        }

        if (isArrayIndex && EventPayloadGuard.ARRAY_INDEX_PATTERN.test(key))
        {
            return `${path ?? ""}[${key}]`;
        }

        if (EventPayloadGuard.SIMPLE_KEY_PATTERN.test(key))
        {
            return path === null ? key : `${path}.${key}`;
        }

        return `${path ?? ""}[<key>]`;
    }
}
