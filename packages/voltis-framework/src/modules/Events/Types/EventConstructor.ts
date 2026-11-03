import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";

/**
 * An event class: the key every listener is registered under, and the
 * class a dispatched event is matched against. Abstract classes count,
 * so a listener may be registered for a base event class — the shared
 * `ApplicationEvent`, say — and hear every event that extends it.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- `any[]` lets an event class with any constructor parameters stand for its instance type, as `ServiceConstructor` does.
export type EventConstructor<EventType extends DispatchableEvent = DispatchableEvent> = abstract new (...args: any[]) => EventType;
