/**
 * The base for the Session module's errors: something the session system
 * could not do, such as read its config, store a value or find its table.
 * They extend `Error`, not an exception family: each is a mechanism
 * failure, not a business rule.
 *
 * Abstract, with an abstract `code`, so every subclass commits to a stable
 * machine-readable identifier. Catch the whole family with
 * `{ exceptions: [SessionError], handler }`.
 */
export abstract class SessionError extends Error
{
    public static readonly displayName: string = "SessionError";

    public abstract readonly code: string;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "SessionError";
    }
}
