import { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";

/**
 * The root of the events the framework itself dispatches: something a
 * framework module did, such as storing a session or attaching a user to
 * one. Application code listens to one as it listens to any event, in a
 * module's `events()` hook, and never dispatches one.
 *
 * ```ts
 * events.listen(SessionUserAttachedEvent, NotifyOfNewDevice);
 * ```
 *
 * A listener can therefore rely on what a framework event says. Every
 * path application code has to an event's listeners refuses one of this
 * branch: `dispatch()`, the events declared on a commit or a
 * transaction, a domain event's release, and a publication into one,
 * which fails the boot. A class of the application's own that extends a
 * framework event class is of this branch too, and is refused the same
 * way.
 *
 * A framework event reaches the listeners that run in the code that
 * dispatched it. It is never queued, so a queued listener registered for
 * one fails the boot: a listener that needs slow work queues a job.
 * A listener that fails is logged and changes nothing for the work the
 * event reports, which already stands.
 */
export abstract class FrameworkEvent extends DispatchableEvent
{
    public static override readonly displayName: string = "FrameworkEvent";

    protected static override readonly dispatchedByFramework: boolean = true;
}
