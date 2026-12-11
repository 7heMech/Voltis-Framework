import type { DispatchableEvent } from "#voltis/modules/Events/DispatchableEvent";
import type { ListenerClosure } from "#voltis/modules/Events/Types/ListenerClosure";
import type { ListenerConstructor } from "#voltis/modules/Events/Types/ListenerConstructor";

/** What `listen()` takes for each listener: a listener class, or a closure. */
export type ListenerReference<EventType extends DispatchableEvent = DispatchableEvent> =
    | ListenerConstructor<EventType>
    | ListenerClosure<EventType>;
