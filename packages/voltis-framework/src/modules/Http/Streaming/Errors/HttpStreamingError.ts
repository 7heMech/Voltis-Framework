/**
 * Module-level base for errors raised by the response-streaming subsystem
 * (writing to a closed stream, constructing an invalid server-sent event,
 * a malformed heartbeat configuration value).
 *
 * These are library / mechanism failures — programmer error at the call
 * site or a misconfiguration — not HTTP-status responses. That is why this
 * base extends `Error` directly rather than `HttpException`: an
 * `HttpException` carries a `statusCode` and is meant to be rendered to
 * the client, whereas by the time most of these can fire the response
 * headers are already on the wire. Mirrors `HttpHeaderError`; see
 * `voltis-result-usage.md` Hard rule 1 for the three-way taxonomy.
 *
 * Userland catches the whole family with a single
 * `{ exceptions: [HttpStreamingError], handler: ... }` registration —
 * prototype-chain dispatch matches every subclass automatically.
 *
 * The class is `abstract` and declares an `abstract readonly code: string`
 * so every subclass commits to a stable machine-readable identifier.
 */
export abstract class HttpStreamingError extends Error
{
    public static readonly displayName: string = "HttpStreamingError";

    public abstract readonly code: string;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "HttpStreamingError";
    }
}
