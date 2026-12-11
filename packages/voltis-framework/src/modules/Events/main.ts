// The root every event extends, through the app's own event bases.
export { DispatchableEvent } from "#voltis/modules/Events/DispatchableEvent";

// The root of the framework's own events, which application code listens
// to and never dispatches. Exported so a listener can be typed against it.
export { FrameworkEvent } from "#voltis/modules/Events/FrameworkEvent";

// Static facade — for route closures and glue code with no
// constructor to inject through.
export { Events } from "#voltis/modules/Events/Events";

// Dispatcher — exposed for constructor injection
// (`constructor(private readonly events: EventDispatcher)`). Same
// instance backs the facade and the helper.
export { EventDispatcher } from "#voltis/modules/Events/EventDispatcher";

// Helper — mirror of `log()` / `hash()` / `config()`
export { events } from "#voltis/modules/Events/Helpers/events";

// Errors — `EventsError` is the family base; catching it via a single
// `{ exceptions: [EventsError], handler: ... }` mapping covers every
// event-system failure mode.
export { EventsError } from "#voltis/modules/Events/Errors/EventsError";
export { ListenerRegistrationError } from "#voltis/modules/Events/Errors/ListenerRegistrationError";
export { ListenerRegistryClosedError } from "#voltis/modules/Events/Errors/ListenerRegistryClosedError";
export { InvalidEventError } from "#voltis/modules/Events/Errors/InvalidEventError";
export { DomainEventDispatchError } from "#voltis/modules/Events/Errors/DomainEventDispatchError";
export { FrameworkEventDispatchError } from "#voltis/modules/Events/Errors/FrameworkEventDispatchError";
export { DomainEventAlreadyReleasedError } from "#voltis/modules/Events/Errors/DomainEventAlreadyReleasedError";
export { EventDispatcherNotReadyError } from "#voltis/modules/Events/Errors/EventDispatcherNotReadyError";
export { EventDispatcherClosedError } from "#voltis/modules/Events/Errors/EventDispatcherClosedError";
export { EventDispatcherWiringError } from "#voltis/modules/Events/Errors/EventDispatcherWiringError";
export { EventDeliveryFailedError } from "#voltis/modules/Events/Errors/EventDeliveryFailedError";
export { EventDispatchDepthExceededError } from "#voltis/modules/Events/Errors/EventDispatchDepthExceededError";
export { EventPayloadError } from "#voltis/modules/Events/Errors/EventPayloadError";
export { QueuedDomainEventError } from "#voltis/modules/Events/Errors/QueuedDomainEventError";

// Registration surfaces — what a module's events() hook, a subscriber's
// subscribe() and a publisher's publish() receive. Type-only: the
// framework builds them; userland only annotates its parameters.
export type { EventRegistrar } from "#voltis/modules/Events/EventRegistrar";
export type { SubscriptionRegistrar } from "#voltis/modules/Events/SubscriptionRegistrar";
export type { PublicationRegistrar } from "#voltis/modules/Events/PublicationRegistrar";

// Types a registration is written against.
export type { EventConstructor } from "#voltis/modules/Events/Types/EventConstructor";
export type { ListenerConstructor } from "#voltis/modules/Events/Types/ListenerConstructor";
export type { ListenerClosure } from "#voltis/modules/Events/Types/ListenerClosure";
export type { ListenerReference } from "#voltis/modules/Events/Types/ListenerReference";
export type { SubscriberConstructor } from "#voltis/modules/Events/Types/SubscriberConstructor";
export type { SubscriptionHandler } from "#voltis/modules/Events/Types/SubscriptionHandler";
export type { PublishableEventClass } from "#voltis/modules/Events/Types/PublishableEventClass";
export type { PublisherConstructor } from "#voltis/modules/Events/Types/PublisherConstructor";
export type { ListenerRegistrationReason } from "#voltis/modules/Events/Types/ListenerRegistrationReason";
export type { EventDispatcherWiringReason } from "#voltis/modules/Events/Types/EventDispatcherWiringReason";
