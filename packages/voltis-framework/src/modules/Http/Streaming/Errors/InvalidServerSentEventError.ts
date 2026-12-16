import { HttpStreamingError } from "#voltis/modules/Http/Streaming/Errors/HttpStreamingError";

/**
 * Thrown when a `ServerSentEvent` is constructed with a field value the
 * WHATWG event-stream wire format cannot carry: an `id` containing NUL or
 * a line break, an `event` name containing a line break, or a `retry`
 * that is not a non-negative whole number of milliseconds. Fail-loud at
 * construction — a malformed field would otherwise corrupt the wire
 * framing for every subsequent event on the connection.
 */
export class InvalidServerSentEventError extends HttpStreamingError
{
    public static override readonly displayName: string = "InvalidServerSentEventError";

    public readonly code = "http-invalid-server-sent-event" as const;

    public constructor(field: string, requirement: string, options?: { cause?: unknown })
    {
        super(`Invalid server-sent event: the '${field}' field ${requirement}.`, options);
        this.name = "InvalidServerSentEventError";
    }
}
