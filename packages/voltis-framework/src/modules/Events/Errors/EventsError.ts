/**
 * The base for the Events module's errors: something the event system
 * could not do — a registration it refused, a dispatch it refused, a
 * listener that failed after its commit had stood. They extend `Error`,
 * not an exception family: each is a mechanism failure, not a business
 * rule.
 *
 * Abstract, with an abstract `code`, so every subclass commits to a
 * stable machine-readable identifier. Catch the whole family with
 * `{ exceptions: [EventsError], handler }`.
 */
export abstract class EventsError extends Error
{
    public static readonly displayName: string = "EventsError";

    public abstract readonly code: string;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "EventsError";
    }
}
