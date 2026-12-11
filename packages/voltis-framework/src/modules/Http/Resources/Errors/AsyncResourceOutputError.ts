import { ResourceError } from "#voltis/modules/Http/Resources/Errors/ResourceError";

/**
 * Thrown when a resource's `toJson()` returns a promise or another
 * thenable.
 *
 * A resource shapes values it already holds, and `make()`,
 * `collection()` and `page()` hand back what `toJson()` returned, as it
 * is. A promise in a response body serialises as `{}`, so the fields
 * would vanish without a word; this names the resource and the fix
 * instead. The compile-time refusal on those methods catches the same
 * mistake wherever `toJson()`'s return type shows the promise; this is
 * the guard for one it does not show.
 */
export class AsyncResourceOutputError extends ResourceError
{
    public static override readonly displayName: string = "AsyncResourceOutputError";

    public override readonly code = "http-resource-async-output" as const;

    /** The resource whose `toJson()` returned the promise, as its class is named. */
    public readonly resourceName: string;

    public constructor(resourceName: string, options?: { cause?: unknown })
    {
        super(
            `${resourceName}.toJson() returned a promise, which a response would send as {}. A resource ` +
            "shapes values it already holds: resolve anything asynchronous, such as a signed URL or a lookup, " +
            "before calling make(), collection() or page(), and pass it in with the input.",
            options
        );
        this.name = "AsyncResourceOutputError";
        this.resourceName = resourceName;
    }
}
