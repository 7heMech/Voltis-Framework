import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { DomainEventReleaser } from "@voltis/modules/Database/Orm/UnitOfWork/DomainEventReleaser";
import { EventDispatcher } from "@voltis/modules/Events/EventDispatcher";
import type { EventRegistrar } from "@voltis/modules/Events/EventRegistrar";

/**
 * A real event dispatcher for a suite that builds the framework by
 * hand, outside a boot: its registration window opened, handed to
 * `registerListeners` as one module's registrar, and closed, so it
 * accepts events at once. Nothing is bound to the `Events` facade's
 * slot. `releaserFor()` connects the unit of work to one, for a suite
 * that builds the unit-of-work engine itself.
 */
export class TestEventDispatcher
{
    public static readonly displayName: string = "TestEventDispatcher";

    /** The label the registrar's refusals name. */
    private static readonly MODULE_LABEL: string = "the test suite";

    /**
     * A dispatcher whose listeners are those `registerListeners`
     * registers, resolving listener classes from `container`; with none
     * given, every event it delivers reaches nobody, while its refusals
     * still apply.
     */
    public static build(container: ServiceContainer, registerListeners?: (events: EventRegistrar) => void): EventDispatcher
    {
        const dispatcher = new EventDispatcher(container);
        const registrationWindow = dispatcher.openRegistration();

        registerListeners?.(registrationWindow.registrarFor(TestEventDispatcher.MODULE_LABEL));
        registrationWindow.close();

        return dispatcher;
    }

    /**
     * The releaser a hand-built unit-of-work engine takes, connected to a
     * dispatcher `build()` builds with the same arguments.
     */
    public static releaserFor(container: ServiceContainer, registerListeners?: (events: EventRegistrar) => void): DomainEventReleaser
    {
        return new DomainEventReleaser(TestEventDispatcher.build(container, registerListeners).connectUnitOfWork());
    }
}
