/**
 * The base for the Queue module's errors: something the queue could not do,
 * such as read its config or take a job at this point. They extend `Error`,
 * not an exception family: each is a mechanism failure, not a business rule.
 *
 * Abstract, with an abstract `code`, so every subclass commits to a stable
 * machine-readable identifier. Catch the whole family with
 * `{ exceptions: [QueueError], handler }`.
 */
export abstract class QueueError extends Error
{
    public static readonly displayName: string = "QueueError";

    public abstract readonly code: string;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "QueueError";
    }
}
