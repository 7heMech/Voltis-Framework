import { EventsError } from "@voltis/modules/Events/Errors/EventsError";
import type { EventDispatcherWiringReason } from "@voltis/modules/Events/Types/EventDispatcherWiringReason";

/**
 * Thrown when one of `EventDispatcher`'s framework seams is called when
 * it may no longer be: a one-shot seam called a second time, or the
 * framework events seam called after the boot closed it. Each is the
 * framework's own wiring; a call the boot did not make would let other
 * code reopen registration, take a second path for domain events or for
 * queued deliveries, or dispatch the framework's own events.
 */
export class EventDispatcherWiringError extends EventsError
{
    public static override readonly displayName: string = "EventDispatcherWiringError";

    public override readonly code = "events-dispatcher-wiring" as const;

    public readonly reason: EventDispatcherWiringReason;

    public constructor(reason: EventDispatcherWiringReason, options?: { cause?: unknown })
    {
        super(EventDispatcherWiringError.messageFor(reason), options);
        this.name = "EventDispatcherWiringError";
        this.reason = reason;
    }

    private static messageFor(reason: EventDispatcherWiringReason): string
    {
        switch (reason)
        {
            case "registration-already-opened":
                return "The event dispatcher's registration window was opened twice. The application's kernel " +
                    "opens it once per boot, to run every module's events() hook; listeners are registered there " +
                    "and nowhere else.";
            case "unit-of-work-already-connected":
                return "The event dispatcher was connected to the unit of work twice. The Database module " +
                    "connects it once per boot, and that connection is the only path that releases domain events.";
            case "queued-delivery-already-connected":
                return "The event dispatcher was connected to the queue twice. The Queue module connects it once " +
                    "per boot, and that connection is the only path a queued listener's delivery takes.";
            case "framework-events-closed":
                return "The event dispatcher's framework events seam was used after the boot closed it. A framework " +
                    "module takes its framework event dispatcher in its register(), and the boot closes the seam " +
                    "before any application code loads, so only the framework dispatches its own events.";
        }
    }
}
