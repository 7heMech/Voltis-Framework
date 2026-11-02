/**
 * Base for the errors a resource raises when it is used in a way that
 * cannot shape a response: a static method run without its class, or a
 * `toJson()` that returns a promise.
 *
 * These are programmer errors, not HTTP-status responses, so this base
 * extends `Error` directly rather than `HttpException`: a plain `Error`
 * is logged in full and answered with a generic 500, where an
 * `HttpException` would show its message to the client.
 *
 * Userland catches the whole family with one
 * `{ exceptions: [ResourceError], handler: ... }` registration.
 *
 * The class is `abstract` and declares an `abstract readonly code`, so
 * a subclass that forgets its code fails to compile.
 */
export abstract class ResourceError extends Error
{
    public static readonly displayName: string = "ResourceError";

    public abstract readonly code: string;

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "ResourceError";
    }
}
