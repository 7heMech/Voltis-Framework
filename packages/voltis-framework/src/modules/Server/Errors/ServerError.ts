/**
 * Base class for Server-module runtime errors — binding failures,
 * instance-lock conflicts, and other server lifecycle problems — so a
 * single `instanceof ServerError` check catches the whole family.
 */
export abstract class ServerError extends Error
{
    public static readonly displayName: string = "ServerError";
}
