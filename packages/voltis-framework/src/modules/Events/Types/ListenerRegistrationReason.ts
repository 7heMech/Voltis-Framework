/**
 * Why a registration in a module's `events()` hook was refused:
 *
 * - `not-an-event`: the class to listen to, publish or publish as does
 *   not extend `DispatchableEvent`.
 * - `not-a-listener`: a listener that is neither a class extending
 *   `Listener` with a `handle()` method nor a closure — a plain class,
 *   most often.
 * - `no-listeners`: `listen()` was given an empty array.
 * - `duplicate-listener`: the same listener class, registered twice
 *   for one event class.
 * - `not-a-subscriber`: a class that does not extend `Subscriber`, or
 *   has no static `subscribe()`.
 * - `duplicate-subscriber`: the same subscriber class, subscribed twice.
 * - `empty-subscriber`: a subscriber whose `subscribe()` declared no
 *   handler.
 * - `not-a-publisher`: a class that does not extend `Publisher`, or
 *   has no static `publish()`.
 * - `duplicate-publisher`: the same publisher class, registered twice.
 * - `empty-publisher`: a publisher whose `publish()` declared nothing.
 * - `not-a-domain-event`: a publication whose source is not a domain
 *   event — only a domain event is published as an application event.
 * - `invalid-publication-target`: a publication whose target is a
 *   domain event or a framework event, or has no static `from()` to
 *   build it with.
 * - `duplicate-publication`: the same domain event published as the
 *   same application event twice, inline or through a publisher.
 * - `async-events-hook`: an `events()` hook that returned a promise.
 *   Registration closes once every hook has returned, so anything it
 *   registered after its first `await` would be refused.
 * - `no-event-dispatcher`: a registration in an application booted
 *   without the Events module, where nothing would deliver an event.
 * - `queued-domain-event`: a queued listener registered for a domain
 *   event. A domain event stays inside its module, and its aggregate's id
 *   would not survive the queue; the module publishes it as an
 *   application event, and that is what a listener queues on.
 * - `queued-framework-event`: a queued listener registered for a
 *   framework event, which is never queued: a worker could not find the
 *   event's class again. A listener that needs slow work runs
 *   in-process and queues a job.
 * - `no-queued-delivery`: a queued listener in an application booted
 *   without the Queue module, where nothing would queue its delivery.
 * - `unqueueable-listener`: a queued listener the queue refused: a class
 *   a worker could not find again, or a queue option outside its domain.
 */
export type ListenerRegistrationReason =
    | "not-an-event"
    | "not-a-listener"
    | "no-listeners"
    | "duplicate-listener"
    | "not-a-subscriber"
    | "duplicate-subscriber"
    | "empty-subscriber"
    | "not-a-publisher"
    | "duplicate-publisher"
    | "empty-publisher"
    | "not-a-domain-event"
    | "invalid-publication-target"
    | "duplicate-publication"
    | "async-events-hook"
    | "no-event-dispatcher"
    | "queued-domain-event"
    | "queued-framework-event"
    | "no-queued-delivery"
    | "unqueueable-listener";
