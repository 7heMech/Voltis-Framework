import { HttpStreamingError } from "@voltis/modules/Http/Streaming/Errors/HttpStreamingError";

/**
 * Thrown by the buffered body surface — `text()`, `json()`, `xml()`,
 * `bytes()`, `arrayBuffer()`, `formData()`, the `request.body.*` views,
 * and `validate()` — once `request.bodyStream()` has claimed the body, and
 * by `bodyStream()` itself on a second call. The framework keeps no
 * buffered copy of a streamed body (the chunks flow to the consumer and
 * are gone), so there is nothing left to parse or re-stream. Fail-loud by
 * design: the alternative is the silent empty read this error exists to
 * prevent. The constructor takes the attempted operation so the message
 * names the exact call that conflicted.
 */
export class RequestBodyAlreadyStreamedError extends HttpStreamingError
{
    public static override readonly displayName: string = "RequestBodyAlreadyStreamedError";

    public readonly code = "http-request-body-already-streamed" as const;

    public constructor(attemptedOperation: string, options?: { cause?: unknown })
    {
        super(
            `Cannot ${attemptedOperation} — the request body is already ` +
            "being streamed via request.bodyStream(). The framework keeps " +
            "no buffered copy of a streamed body: consume it from the " +
            "stream, or drop the bodyStream() call to use the buffered " +
            "accessors.",
            options
        );
        this.name = "RequestBodyAlreadyStreamedError";
    }
}
