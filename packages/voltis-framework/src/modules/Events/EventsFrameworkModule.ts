import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { EventDispatcher } from "@voltis/modules/Events/EventDispatcher";
import { setGlobalEventDispatcher } from "@voltis/modules/Events/Internal/GlobalEventDispatcherAccessor";
import { FrameworkModule } from "@voltis/modules/System/FrameworkModule";

/**
 * Wires the Events module: one `EventDispatcher` per boot, published on
 * the `Events` facade's slot and registered on the container for
 * injection. Its listener registry stays internal — registered only
 * through the dispatcher's own seams, never the container, so its
 * class name reserves nothing against userland classes.
 *
 * No settings, so no config file.
 */
export class EventsFrameworkModule extends FrameworkModule
{
    // Names this module in shutdown diagnostics (a hung hook is reported
    // by displayName), which must survive minification.
    public static readonly displayName: string = "EventsFrameworkModule";

    public override register(container: ServiceContainer): void
    {
        // Built here, not in a field: one module instance serves every
        // boot in the process, and each boot gets a dispatcher of its own.
        const dispatcher = new EventDispatcher(container);

        // Publish on the global accessor first so any later module's
        // register()/boot() can reach the dispatcher through the facade
        // without a container round-trip.
        setGlobalEventDispatcher(dispatcher);

        container.registerFrameworkSingleton(EventDispatcher, dispatcher, "EventDispatcher");
    }

    public override boot(_container: ServiceContainer): void
    {
        // No post-config work required.
    }

    /**
     * Closes this boot's dispatcher, read from the container this
     * shutdown runs against — never from a field another boot may have
     * replaced. Nothing is buffered in-process, so nothing is flushed:
     * every delivery runs inside the request or command that caused it,
     * which the HTTP drain and the command's own run already wait for.
     * App shutdown callbacks and modules' shutdown hooks run before this
     * one and may still dispatch; anything later is refused.
     */
    public override async shutdown(container: ServiceContainer): Promise<void>
    {
        if (container.has(EventDispatcher) === false)
        {
            return;
        }

        const dispatcher = await container.resolve(EventDispatcher);

        dispatcher.close();
    }
}
