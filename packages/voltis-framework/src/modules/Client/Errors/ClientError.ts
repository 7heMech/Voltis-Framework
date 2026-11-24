/**
 * The base for the errors the browser client raises: a request it would
 * not send, or an answer it could not hand back as the value the caller
 * asked for. They extend `Error` directly, as each is a failure of the
 * exchange itself and not a business rule.
 *
 * Abstract, with an abstract `code`, so every subclass commits to a
 * stable machine-readable identifier. `error instanceof ClientError`
 * tells one of these apart from anything else a page's code throws. A
 * request the browser could not send at all, with the network down say,
 * is not one of them: `fetch()`'s own error is passed on unchanged.
 */
export abstract class ClientError extends Error
{
    public static readonly displayName: string = "ClientError";

    public abstract readonly code: string;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "ClientError";
    }
}
