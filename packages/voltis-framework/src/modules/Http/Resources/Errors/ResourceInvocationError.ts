/**
 * Thrown when a resource's `make()`, `collection()` or `page()` runs
 * without a resource class as `this`.
 *
 * The usual cause is passing `make` as a callback —
 * `items.map(UserResource.make)` type-checks, but the call loses its
 * class — and the other is calling the abstract `Resource` base
 * itself. Either way there is no `toJson` to run, so this names the
 * fix instead of letting an opaque `TypeError` escape.
 *
 * This is a programmer error, not an HTTP-status response, so it
 * extends `Error` directly rather than `HttpException`.
 */
export class ResourceInvocationError extends Error
{
    public static readonly displayName: string = "ResourceInvocationError";

    public readonly code = "http-resource-invocation" as const;

    public constructor()
    {
        super(
            "A resource's make(), collection() or page() ran without its class: call it on the class, as " +
            "UserResource.make(user). Passing make as a callback, as in items.map(UserResource.make), " +
            "detaches it from its class; use UserResource.collection(items) for a list, or " +
            "UserResource.page(page) for a page."
        );
        this.name = "ResourceInvocationError";
    }
}
