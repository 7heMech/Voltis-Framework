import { EventsError } from "@voltis/modules/Events/Errors/EventsError";
import type { ListenerRegistrationReason } from "@voltis/modules/Events/Types/ListenerRegistrationReason";

/**
 * Thrown at boot when a module makes a registration the event system
 * refuses: `reason` says which, and the message names the module and
 * the classes involved.
 */
export class ListenerRegistrationError extends EventsError
{
    public static override readonly displayName: string = "ListenerRegistrationError";

    public override readonly code = "events-listener-registration" as const;

    public readonly reason: ListenerRegistrationReason;

    /** The module whose `events()` hook made the registration. */
    public readonly moduleLabel: string;

    public constructor(reason: ListenerRegistrationReason, moduleLabel: string, detail: string, options?: { cause?: unknown })
    {
        super(`${moduleLabel} made an event registration the event system refuses: ${detail}`, options);
        this.name = "ListenerRegistrationError";
        this.reason = reason;
        this.moduleLabel = moduleLabel;
    }
}
