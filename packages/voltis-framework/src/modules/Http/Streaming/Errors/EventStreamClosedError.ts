import { HttpStreamingError } from "@voltis/modules/Http/Streaming/Errors/HttpStreamingError";

/**
 * Thrown by `EventStreamWriter.send()` / `comment()` after the event
 * stream has ended — whether by an explicit `close()`, the producer
 * finishing, or the client disconnecting. Fail-loud by design: the
 * canonical loop passes `stream.signal` upstream and stops on abort, so a
 * well-behaved producer never reaches this.
 */
export class EventStreamClosedError extends HttpStreamingError
{
    public static override readonly displayName: string = "EventStreamClosedError";

    public readonly code = "http-event-stream-closed" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            "Cannot send on this event stream — it has already closed " +
            "(explicit close, producer completion, or client disconnect). " +
            "Check `stream.closed` or observe `stream.signal` before sending.",
            options
        );
        this.name = "EventStreamClosedError";
    }
}
