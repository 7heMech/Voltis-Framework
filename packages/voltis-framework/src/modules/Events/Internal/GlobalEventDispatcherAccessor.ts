import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import type { EventDispatcher } from "@voltis/modules/Events/EventDispatcher";

/**
 * Global slot for the `EventDispatcher` the Events module builds on
 * every boot — see {@link GlobalServiceSlot} for the cross-bundle
 * `Symbol.for` rationale every accessor shares.
 *
 * Read by the `Events` facade, the `events()` helper and
 * `EventDispatchGateway`, the three consumers with no wiring path; every
 * wired consumer injects `EventDispatcher` from the container instead.
 * No lazy-init fallback: a dispatcher built outside the boot would hold
 * no listeners, so a read before `EventsFrameworkModule.register` has
 * bound one fails loud.
 */
const eventDispatcherSlot = new GlobalServiceSlot<EventDispatcher>({
    slotKey: "voltis.framework.GlobalEventDispatcherAccessor.slot",
    serviceLabel: "Events.* / events() / EventDispatcher",
    bootHint:
        "was used before the Events module finished its boot. " +
        "Ensure the Application has been instantiated and booted before dispatching events through the facade.",
});

export function setGlobalEventDispatcher(dispatcher: EventDispatcher): void
{
    eventDispatcherSlot.bind(dispatcher);
}

export function getGlobalEventDispatcher(): EventDispatcher
{
    return eventDispatcherSlot.get();
}

export function hasGlobalEventDispatcher(): boolean
{
    return eventDispatcherSlot.isBound();
}

export function resetGlobalEventDispatcher(): void
{
    eventDispatcherSlot.reset();
}
