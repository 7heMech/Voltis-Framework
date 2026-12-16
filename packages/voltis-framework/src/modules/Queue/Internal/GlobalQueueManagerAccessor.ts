import { GlobalServiceSlot } from "#voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import type { QueueManager } from "#voltis/modules/Queue/QueueManager";

/**
 * Global slot for the `QueueManager` the Queue module builds on every boot —
 * see {@link GlobalServiceSlot} for the cross-bundle `Symbol.for` rationale
 * every accessor shares.
 *
 * Read by the `Queue` facade, the `queue()` helper and `QueueGateway`, the
 * three consumers with no wiring path; every wired consumer injects
 * `QueueManager` from the container instead. No lazy-init fallback: a manager
 * built outside the boot would have no settings, so a read before
 * `QueueFrameworkModule.register` has bound one fails loud.
 */
const queueManagerSlot = new GlobalServiceSlot<QueueManager>({
    slotKey: "voltis.framework.GlobalQueueManagerAccessor.slot",
    serviceLabel: "Queue.* / queue() / QueueManager",
    bootHint:
        "was used before the Queue module finished its boot. " +
        "Ensure the Application has been instantiated (and 'config/queue.ts' exists) before queueing jobs through the facade.",
});

export function setGlobalQueueManager(manager: QueueManager): void
{
    queueManagerSlot.bind(manager);
}

export function getGlobalQueueManager(): QueueManager
{
    return queueManagerSlot.get();
}

export function hasGlobalQueueManager(): boolean
{
    return queueManagerSlot.isBound();
}

export function resetGlobalQueueManager(): void
{
    queueManagerSlot.reset();
}
