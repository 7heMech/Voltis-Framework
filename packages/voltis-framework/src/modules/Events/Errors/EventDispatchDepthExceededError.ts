import { EventsError } from "#voltis/modules/Events/Errors/EventsError";

/**
 * Thrown when a chain of nested dispatches — a listener dispatching an
 * event whose listener dispatches another, and so on — passes the
 * deepest a chain may go. Such a chain is almost always a cycle: two
 * events whose listeners dispatch each other. Because every `await`
 * resets the call stack, a cycle never overflows it; without this
 * limit it would hang its request, or, with listeners that never wait
 * on anything, keep the process from serving any other.
 *
 * The message names the most recent events in the chain, oldest first,
 * so the cycle reads straight off it.
 */
export class EventDispatchDepthExceededError extends EventsError
{
    public static override readonly displayName: string = "EventDispatchDepthExceededError";

    public override readonly code = "events-dispatch-depth-exceeded" as const;

    /** The deepest a chain of nested dispatches may go. */
    public readonly maximumDepth: number;

    /** The most recent events in the chain, oldest first, by class name. */
    public readonly recentEventNames: readonly string[];

    public constructor(maximumDepth: number, recentEventNames: readonly string[], options?: { cause?: unknown })
    {
        super(
            `A chain of nested event dispatches passed ${maximumDepth} levels, which is almost always a cycle: ` +
            `events whose listeners dispatch each other. The most recent dispatches, oldest first: ` +
            `${recentEventNames.join(" → ")}. Break the cycle, or, for recursion over data that is genuinely ` +
            "this deep, handle the levels in one listener rather than one dispatch per level.",
            options
        );
        this.name = "EventDispatchDepthExceededError";
        this.maximumDepth = maximumDepth;
        this.recentEventNames = recentEventNames;
    }
}
