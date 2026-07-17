import { HttpStreamingError } from "@voltis/modules/Http/Streaming/Errors/HttpStreamingError";

/**
 * Thrown by `StreamWriter.write()` after the stream has ended — whether by
 * an explicit `close()`, the producer finishing, or the client
 * disconnecting. Fail-loud by design: continuing to write to a dead stream
 * is a state error, and the canonical producer loop never hits this
 * because a disconnect aborts `stream.signal` and ends the loop first.
 */
export class StreamClosedError extends HttpStreamingError
{
    public static override readonly displayName: string = "StreamClosedError";

    public readonly code = "http-stream-closed" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "Cannot write to this response stream — it has already closed " +
            "(explicit close, producer completion, or client disconnect). " +
            "Check `stream.closed` or observe `stream.signal` before writing.",
            options
        );
        this.name = "StreamClosedError";
    }
}
