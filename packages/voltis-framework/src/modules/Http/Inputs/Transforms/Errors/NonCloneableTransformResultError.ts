/**
 * Thrown when `request.validate(...)` cannot take the mutable body snapshot
 * it hands to the validation pipeline, because the parsed body contains a
 * value `structuredClone` cannot copy.
 *
 * `JSON.parse` output is always structured-cloneable, so the only way a
 * non-cloneable value (a function, symbol, promise, stream, …) reaches the
 * snapshot is an input transform returning one — a violation of the
 * `InputTransform` contract, which is to return reshaped plain data. That
 * makes this a server-side misconfiguration, never a client error: the fix
 * is in the transform, not the request, so the error surfaces as a 500 that
 * names the real culprit instead of a bare `DataCloneError` escaping from
 * framework internals. The original clone failure is preserved on `cause`.
 *
 * This is a library / mechanism failure, not an HTTP-status response, so it
 * extends `Error` directly rather than `HttpException` — mirroring
 * `InvalidBodySizeLimitError`.
 */
export class NonCloneableTransformResultError extends Error
{
    public static readonly displayName: string = "NonCloneableTransformResultError";

    public readonly code = "http-non-cloneable-transform-result" as const;

    public constructor(cause: unknown)
    {
        super(
            "request.validate() could not snapshot the request body: the parsed body contains a value that " +
            "cannot be structured-cloned. JSON parse output is always cloneable, so an input transform on the " +
            "HTTP kernel has returned a non-data value (a function, symbol, promise, or stream). Fix that " +
            "transform to return plain data.",
            { cause }
        );
        this.name = "NonCloneableTransformResultError";
    }
}
