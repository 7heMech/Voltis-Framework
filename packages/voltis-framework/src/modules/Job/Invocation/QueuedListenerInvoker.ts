import type { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { DispatchableEvent } from "#voltis/modules/Events/DispatchableEvent";
import type { ListenerConstructor } from "#voltis/modules/Events/Types/ListenerConstructor";

export type QueuedListenerInvocation = {
    readonly listenerClass: ListenerConstructor;
    readonly event: DispatchableEvent;
    readonly serviceContainer: ServiceContainer;
    readonly requestScopedInstanceStore: RequestScopedInstanceStore;
};

/**
 * Runs one delivery of a queued listener on a worker: resolves the
 * listener from the container, in the attempt's request scope, and calls
 * its `handle()` with the event, as the event dispatcher calls a listener
 * that is not queued. Resolving is part of the delivery, so a wiring
 * error fails the attempt.
 */
export class QueuedListenerInvoker
{
    public static readonly displayName: string = "QueuedListenerInvoker";

    public async invokeHandle(invocation: QueuedListenerInvocation): Promise<void>
    {
        const listener = await invocation.serviceContainer.resolve(
            invocation.listenerClass,
            invocation.requestScopedInstanceStore
        );

        await listener.handle(invocation.event);
    }
}
