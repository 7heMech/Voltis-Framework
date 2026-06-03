/**
 * Module-level base for errors thrown while constructing or parsing HTTP
 * header value objects (entity-tags, Cache-Control directives, and so on).
 *
 * These are library / mechanism failures — the caller supplied a value that
 * cannot be represented in the header's grammar — not HTTP-status responses.
 * That is why this base extends `Error` directly rather than `HttpException`:
 * an `HttpException` carries a `statusCode` and is meant to be rendered to the
 * client, whereas an `HttpHeaderError` signals programmer error at the call
 * site. See `voltis-result-usage.md` Hard rule 1 for the three-way taxonomy.
 *
 * Userland catches the whole family with a single
 * `{ exceptions: [HttpHeaderError], handler: ... }` registration —
 * prototype-chain dispatch matches every subclass automatically.
 *
 * The class is `abstract` and declares an `abstract readonly code: string` so
 * every subclass commits to a stable machine-readable identifier; a future
 * subclass that forgets to declare `code` fails to compile rather than
 * shipping a silent `undefined`.
 */
export abstract class HttpHeaderError extends Error
{
    public static readonly displayName: string = "HttpHeaderError";

    public abstract readonly code: string;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "HttpHeaderError";
    }
}
