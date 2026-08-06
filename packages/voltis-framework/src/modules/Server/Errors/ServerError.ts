/**
 * Base class for Server-module runtime errors — binding failures,
 * instance-lock conflicts, and other server lifecycle problems.
 *
 * Every Server error extends this type so userland can `catch` a
 * single class (`instanceof ServerError`) to handle the whole family,
 * mirroring the per-module error bases elsewhere in the framework.
 * The family is exported from `voltis/server`.
 *
 * The constructor defaults `name` to the family name so a future
 * subclass that forgets its own assignment still reports as a
 * ServerError — never as a bare "Error" — in a minified bundle.
 */
export abstract class ServerError extends Error
{
    public static readonly displayName: string = "ServerError";

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options as ErrorOptions | undefined);
        this.name = "ServerError";
    }
}
