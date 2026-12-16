import { HttpStreamingError } from "#voltis/modules/Http/Streaming/Errors/HttpStreamingError";

/**
 * Thrown by `request.bodyStream()` when the body has already been consumed
 * through the buffered path — any of `text()`, `json()`, `xml()`,
 * `bytes()`, `arrayBuffer()`, `formData()`, the `request.body.*` views, or
 * `validate()`. A request body arrives over the socket exactly once, so a
 * request is consumed in exactly one mode: once buffering has begun there
 * is nothing left on the wire to stream, and handing back a stream over
 * the buffered copy would misrepresent the memory cost the caller opted
 * out of. Fail-loud by design — pick one consumption mode per request.
 */
export class RequestBodyAlreadyBufferedError extends HttpStreamingError
{
    public static override readonly displayName: string = "RequestBodyAlreadyBufferedError";

    public readonly code = "http-request-body-already-buffered" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "Cannot stream this request body — it has already been read " +
            "through a buffered accessor (text/json/xml/bytes/arrayBuffer/" +
            "formData, the request.body views, or validate()). A request " +
            "body arrives once: pick ONE consumption mode per request.",
            options
        );
        this.name = "RequestBodyAlreadyBufferedError";
    }
}
