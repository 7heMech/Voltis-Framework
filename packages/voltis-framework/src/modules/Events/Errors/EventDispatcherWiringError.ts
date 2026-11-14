import { EventsError } from "@voltis/modules/Events/Errors/EventsError";
import type { EventDispatcherWiringReason } from "@voltis/modules/Events/Types/EventDispatcherWiringReason";

/**
 * Thrown when one of `EventDispatcher`'s one-shot framework seams is
 * called a second time. Each is the framework's own wiring, called once
 * per boot; a second call would let code outside the boot reopen
 * registration, or take a second path for domain events or for queued
 * deliveries.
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
        }
    }
}
