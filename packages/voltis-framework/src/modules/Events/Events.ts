import type { DispatchableEvent } from "#voltis/modules/Events/DispatchableEvent";
import type { EventDispatcher } from "#voltis/modules/Events/EventDispatcher";
import { getGlobalEventDispatcher, setGlobalEventDispatcher } from "#voltis/modules/Events/Internal/GlobalEventDispatcherAccessor";
import type { EventConstructor } from "#voltis/modules/Events/Types/EventConstructor";

/**
 * Static facade for dispatching events, a thin proxy over the
 * application's `EventDispatcher`, for code with no constructor to
 * inject through — a route closure, glue code:
 *
 *   ```ts
 *   await Events.dispatch(new PasswordChangedEvent(userId));
 *   ```
 *
 * Classes the container builds inject `EventDispatcher` instead. Every
 * path reaches the same dispatcher, so a dispatch behaves the same
 * whichever is used.
 *
 * Bound once at boot inside `EventsFrameworkModule.register`; tests can
 * rebind with `Events.bind(...)`. Not named `Event`, which would shadow
 * the runtime's own global `Event` class.
 */
export abstract class Events
{
    public static readonly displayName: string = "Events";

    /** Delivers `event` to its listeners now; see `EventDispatcher.dispatch()`. */
    public static async dispatch(event: DispatchableEvent): Promise<void>
    {
        await getGlobalEventDispatcher().dispatch(event);
    }

    /** Whether an event of `eventClass` would reach any listener. */
    public static hasListeners(eventClass: EventConstructor): boolean
    {
        return getGlobalEventDispatcher().hasListeners(eventClass);
    }

    /**
     * Binds the dispatcher the facade delegates to. The Events module
     * binds it at boot; tests may bind their own.
     */
    public static bind(dispatcher: EventDispatcher): void
    {
        setGlobalEventDispatcher(dispatcher);
    }

    /**
     * Returns the bound dispatcher: an escape hatch, and what a framework
     * module's `register()` reads to reach it without a container
     * round-trip.
     */
    public static current(): EventDispatcher
    {
        return getGlobalEventDispatcher();
    }

    // TODO: fake() — for an application's own tests, a dispatcher that
    // records what is dispatched and released instead of delivering it,
    // with typed assertions over what it recorded.
}
