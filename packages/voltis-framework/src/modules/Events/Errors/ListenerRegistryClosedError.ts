import { EventsError } from "@voltis/modules/Events/Errors/EventsError";

/**
 * Thrown when a registration arrives after the registration window
 * closed: listeners are registered only while the window is open, at
 * boot, so a registrar kept and called later is refused.
 */
export class ListenerRegistryClosedError extends EventsError
{
    public static override readonly displayName: string = "ListenerRegistryClosedError";

    public override readonly code = "events-listener-registry-closed" as const;

    /** The module whose registrar was called after the window closed. */
    public readonly moduleLabel: string;

    public constructor(moduleLabel: string, options?: { cause?: unknown })
    {
        super(
            `${moduleLabel} registered a listener after the registration window closed. Listeners are ` +
            "registered only inside a module's events() hook, which runs once while the application boots; " +
            "a registrar kept and called later is refused, so the listeners every request sees never change " +
            "while the application runs.",
            options
        );
        this.name = "ListenerRegistryClosedError";
        this.moduleLabel = moduleLabel;
    }
}
