/**
 * Module-level base for errors raised while building, validating, or
 * serialising cookies.
 *
 * Library / mechanism failures — a cookie name is not a valid token, a
 * `__Host-` prefix's constraints are violated, `SameSite=None` was set
 * without `Secure`, or an encrypted cookie blew the size budget. These are
 * not HTTP-status responses, so this base extends `Error` directly rather
 * than `HttpException`: they signal programmer / configuration error at the
 * point a cookie is built or flushed, not a response to render to a client.
 * See `voltis-result-usage.md` Hard rule 1 for the three-way taxonomy.
 *
 * Userland catches the whole family with a single
 * `{ exceptions: [CookieError], handler: ... }` registration — prototype-chain
 * dispatch matches every subclass automatically.
 *
 * The class is `abstract` and declares an `abstract readonly code: string` so
 * every subclass commits to a stable machine-readable identifier; a future
 * subclass that forgets to declare `code` fails to compile rather than
 * shipping a silent `undefined`.
 */
export abstract class CookieError extends Error
{
    public static readonly displayName: string = "CookieError";

    public abstract readonly code: string;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "CookieError";
    }
}
