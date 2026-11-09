import type { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";
import type { EventConstructor } from "@voltis/modules/Events/Types/EventConstructor";
import type { QueuedListenerQueue } from "@voltis/modules/Events/Types/QueuedListenerQueue";
import type { RegistrationOrigin } from "@voltis/modules/Events/Types/RegistrationOrigin";

/**
 * A listener class as the registry holds it, its event type erased.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- `any[]`: the container injects the listener's constructor dependencies.
type ErasedListenerClass = new (...args: any[]) => { readonly handle: (event: DispatchableEvent) => unknown };

/**
 * One registration the registry holds for an event class, in the form
 * the dispatcher runs it. The event types are erased: the registry
 * hands a registration only events of the class it was registered for,
 * or of a subclass, which its typed registration already accepted.
 *
 * - `listener-class`: a `Listener` class the container resolves for
 *   each dispatch, whose `handle()` receives the event.
 * - `queued-listener`: a `Listener` class declaring `queued = true`.
 *   The dispatcher queues one delivery of the event to it, through the
 *   queue the registration holds, and a queue worker runs it.
 * - `closure`: a listener written inline in an `events()` hook.
 * - `subscriber`: one handler of a `Subscriber` class, called with the
 *   subscriber resolved for this dispatch and the event.
 * - `publication`: a domain event published as an application event,
 *   built by the target class's static `from()` and delivered in turn.
 */
export type ListenerRegistration =
    | {
        readonly kind: "listener-class";
        readonly eventClass: EventConstructor;
        readonly listenerClass: ErasedListenerClass;
        readonly origin: RegistrationOrigin;
    }
    | {
        readonly kind: "queued-listener";
        readonly eventClass: EventConstructor;
        readonly listenerClass: ErasedListenerClass;
        readonly queue: QueuedListenerQueue;
        readonly origin: RegistrationOrigin;
    }
    | {
        readonly kind: "closure";
        readonly eventClass: EventConstructor;
        readonly closure: (event: DispatchableEvent) => unknown;
        readonly origin: RegistrationOrigin;
    }
    | {
        readonly kind: "subscriber";
        readonly eventClass: EventConstructor;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- `any[]`: the container injects the subscriber's constructor dependencies.
        readonly subscriberClass: new (...args: any[]) => object;
        readonly handler: (subscriber: object, event: DispatchableEvent) => unknown;
        readonly origin: RegistrationOrigin;
    }
    | {
        readonly kind: "publication";
        readonly eventClass: EventConstructor;
        readonly targetClass: EventConstructor;
        readonly buildTarget: (event: DispatchableEvent) => DispatchableEvent;
        readonly origin: RegistrationOrigin;
    };
