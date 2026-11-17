/**
 * How the Events module recognises the classes it is handed — an
 * event, a listener, a subscriber, a publisher — without importing the
 * modules that declare them, and without `instanceof`.
 *
 * Each base class carries a static brand keyed by one of these
 * symbols, and statics are inherited, so every subclass carries it
 * too. They are `Symbol.for` keys deliberately: the framework bundle
 * and a dynamically-imported workspace copy must agree on one key, so
 * a class from either copy is recognised. A symbol-keyed static cannot
 * arrive in data, and none of these symbols is exported from
 * `voltis/events`: they are the framework's to read.
 *
 * Not exported from the module's barrel: the base classes that carry a
 * brand import it, and the root event imports it to brand itself.
 */
export abstract class EventProtocol
{
    public static readonly displayName: string = "EventProtocol";

    /** Carried by `DispatchableEvent`, so by every event class. */
    public static readonly EVENT_BRAND: unique symbol = Symbol.for("voltis.framework.EventProtocol.event");

    /** Carried by a listener base class, so by every listener class. */
    public static readonly LISTENER_BRAND: unique symbol = Symbol.for("voltis.framework.EventProtocol.listener");

    /** Carried by a subscriber base class, so by every subscriber class. */
    public static readonly SUBSCRIBER_BRAND: unique symbol = Symbol.for("voltis.framework.EventProtocol.subscriber");

    /** Carried by a publisher base class, so by every publisher class. */
    public static readonly PUBLISHER_BRAND: unique symbol = Symbol.for("voltis.framework.EventProtocol.publisher");

    /** Whether `value` is an event class: `DispatchableEvent` or a subclass of it. */
    public static isEventClass(value: unknown): value is abstract new (...args: never[]) => object
    {
        return EventProtocol.carriesBrand(value, EventProtocol.EVENT_BRAND);
    }

    /** Whether `value` is an instance of an event class. */
    public static isEvent(value: unknown): value is object
    {
        if (typeof value !== "object" || value === null)
        {
            return false;
        }

        return EventProtocol.isEventClass(Reflect.get(value, "constructor"));
    }

    /**
     * Whether `eventClass` reaches listeners only through the commit
     * that releases it. `DispatchableEvent` declares the protected
     * static `releasedByCommit` as `false`, and a branch that is
     * released by commits overrides it, so its every class inherits
     * `true`. Read here by name, since the class overriding it is not
     * the Events module's to import.
     */
    public static isReleasedByCommit(eventClass: unknown): boolean
    {
        return EventProtocol.isEventClass(eventClass) && Reflect.get(eventClass, "releasedByCommit") === true;
    }

    /**
     * Whether `eventClass` is one of the framework's own events, which
     * application code may listen to and never dispatch.
     * `DispatchableEvent` declares the protected static
     * `dispatchedByFramework` as `false`, and the framework's branch
     * overrides it, so its every class inherits `true`. Read here by name,
     * as `releasedByCommit` is.
     */
    public static isDispatchedByFramework(eventClass: unknown): boolean
    {
        return EventProtocol.isEventClass(eventClass) && Reflect.get(eventClass, "dispatchedByFramework") === true;
    }

    /** Whether `value` is a listener class: one carrying the listener brand. */
    public static isListenerClass(value: unknown): boolean
    {
        return EventProtocol.carriesBrand(value, EventProtocol.LISTENER_BRAND);
    }

    /**
     * Whether a listener class runs on the queue rather than inside the
     * code that dispatched: its static `queued` is `true`. Read by name,
     * since `Listener`, which declares it, is not the Events module's to
     * import.
     */
    public static isQueuedListener(listenerClass: unknown): boolean
    {
        return EventProtocol.isListenerClass(listenerClass) && Reflect.get(listenerClass as object, "queued") === true;
    }

    /** Whether `value` is a subscriber class: one carrying the subscriber brand. */
    public static isSubscriberClass(value: unknown): boolean
    {
        return EventProtocol.carriesBrand(value, EventProtocol.SUBSCRIBER_BRAND);
    }

    /** Whether `value` is a publisher class: one carrying the publisher brand. */
    public static isPublisherClass(value: unknown): boolean
    {
        return EventProtocol.carriesBrand(value, EventProtocol.PUBLISHER_BRAND);
    }

    private static carriesBrand(value: unknown, brand: symbol): boolean
    {
        return typeof value === "function" && Reflect.get(value, brand) === true;
    }
}
