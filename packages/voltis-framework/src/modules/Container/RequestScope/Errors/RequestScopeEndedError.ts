/**
 * Thrown when request-scoped state is read inside a frame whose store
 * has already been disposed — the scope existed, but its invocation is
 * over. Distinct from {@link NoActiveRequestScopeError} (no frame at
 * all) so the two failure modes surface with their own explanations.
 */
export class RequestScopeEndedError extends Error
{
    public static readonly displayName: string = "RequestScopeEndedError";

    public readonly serviceLabel: string;

    public constructor(options: { readonly serviceLabel: string })
    {
        super(
            `${options.serviceLabel} was read after its request scope ended — the handler already ` +
            "returned and the per-request store was disposed. This typically means a streaming producer " +
            "(an SSE or streamed-response body runs after the handler settles) or another deferred " +
            "callback outlived the invocation; the request scope is valid only until the handler " +
            "returns. Resolve the service before returning the streamed response and close over it, or " +
            "capture the values you need up front."
        );
        this.name = "RequestScopeEndedError";
        this.serviceLabel = options.serviceLabel;
    }
}
