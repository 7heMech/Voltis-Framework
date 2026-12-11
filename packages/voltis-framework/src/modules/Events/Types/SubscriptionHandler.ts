import type { DispatchableEvent } from "#voltis/modules/Events/DispatchableEvent";

/**
 * One handler a subscriber declares in its static `subscribe()`: called
 * with the subscriber, resolved from the container for this dispatch,
 * and the event, typed as the class it was declared for — usually a
 * one-line call to the subscriber's method for that event. Its return
 * is awaited, whatever it is.
 */
export type SubscriptionHandler<SubscriberType extends object, EventType extends DispatchableEvent = DispatchableEvent> =
    (subscriber: SubscriberType, event: EventType) => unknown;
