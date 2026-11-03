import { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";
import type { ListenerRegistry } from "@voltis/modules/Events/ListenerRegistry";

/**
 * The handle `EventDispatcher.openRegistration()` returns, once per
 * boot: it builds a registrar for each module, lists the classes the
 * container will resolve for a dispatch, and closes registration once
 * every module has registered. After `close()`, every registrar it
 * built refuses, and the dispatcher starts accepting events.
 *
 * Not exported from the module's barrel: it is the boot's.
 */
export class ListenerRegistrationWindow
{
    public static readonly displayName: string = "ListenerRegistrationWindow";

    private readonly registry: ListenerRegistry;

    public constructor(registry: ListenerRegistry)
    {
        this.registry = registry;
    }

    /** The registrar for one module; `moduleLabel` names the module in its refusals. */
    public registrarFor(moduleLabel: string): EventRegistrar
    {
        return new EventRegistrar(this.registry, moduleLabel);
    }

    /**
     * Every listener and subscriber class registered so far, once each:
     * the extra roots boot-time graph validation walks, so a missing
     * binding below one fails the boot.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- `any[]`: the container injects these classes' constructor dependencies.
    public listenerClasses(): readonly (new (...args: any[]) => object)[]
    {
        return this.registry.listenerClasses();
    }

    /** Ends registration: the listeners every event reaches are fixed from here on. */
    public close(): void
    {
        this.registry.close();
    }
}
