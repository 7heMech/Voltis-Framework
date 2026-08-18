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
            `${options.serviceLabel} was read after its request scope ended — the request settled and ` +
            "its per-request store was disposed. The scope lives until the request settles: when the " +
            "handler returns for buffered responses, when the stream closes, errors, or the client " +
            "disconnects for streamed ones (a streaming producer keeps a live scope for the stream's " +
            "whole life), and when the invocation completes for console commands. This read came from " +
            "work that outlived the request — a detached timer, a fire-and-forget task, or code running " +
            "after the stream ended. Resolve services while the request is live and close over them, or " +
            "capture the values you need up front."
        );
        this.name = "RequestScopeEndedError";
        this.serviceLabel = options.serviceLabel;
    }
}
