import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";

/**
 * A listener written inline, in a module's `events()` hook. It receives
 * the event, typed as the class it was registered for, and its return
 * is awaited, whatever it is.
 */
export type ListenerClosure<EventType extends DispatchableEvent = DispatchableEvent> = (event: EventType) => unknown;
