import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";

/**
 * A listener class for `EventType`: a class extending the application
 * layer's `Listener`, whose `handle()` accepts the event. `handle` is
 * typed as a function property rather than a method so its parameter
 * is checked strictly: a listener whose `handle()` takes a narrower
 * event than the one it is registered for fails to compile. Its return
 * is awaited, whatever it is.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- `any[]` lets a listener class declare whatever constructor dependencies the container injects, as `ServiceConstructor` does.
export type ListenerConstructor<EventType extends DispatchableEvent = DispatchableEvent> = new (...args: any[]) => {
    readonly handle: (event: EventType) => unknown;
};
