import type { DispatchableEvent } from "#voltis/modules/Events/DispatchableEvent";
import type { ListenerConstructor } from "#voltis/modules/Events/Types/ListenerConstructor";

/**
 * What the queue gives the event dispatcher, through
 * `EventDispatcher.connectQueuedDelivery()`, so a queued listener's
 * delivery is queued rather than run, without the Events module
 * importing the queue. Each check throws the queue's own error.
 */
export type QueuedListenerQueue = {
    /**
     * Refuses, as the listener is registered, a queued listener the queue
     * could not run: a class a worker could not find again by its key, or
     * a queue option outside its domain.
     */
    readonly requireQueueableListener: (listenerClass: ListenerConstructor) => void;

    /**
     * Refuses an event a queued listener could not receive: one of a class
     * a worker could not find again by its key, or one holding a value the
     * queue cannot carry. Synchronous, so a commit can refuse before any SQL.
     */
    readonly requireQueueableEvent: (event: DispatchableEvent) => void;

    /** Queues one delivery of `event` to `listenerClass`, which a worker runs. */
    readonly push: (listenerClass: ListenerConstructor, event: DispatchableEvent) => Promise<void>;
};
