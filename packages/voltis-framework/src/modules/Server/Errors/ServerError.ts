/**
 * Base class for Server-module runtime errors — binding failures,
 * instance-lock conflicts, and other server lifecycle problems.
 *
 * Every Server error extends this type so userland can `catch` a
 * single class (`instanceof ServerError`) to handle the whole family,
 * mirroring the per-module error bases elsewhere in the framework.
 */
export abstract class ServerError extends Error
{
    public static readonly displayName: string = "ServerError";
}
