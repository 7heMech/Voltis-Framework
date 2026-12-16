import { InvalidServerSentEventError } from "#voltis/modules/Http/Streaming/Errors/InvalidServerSentEventError";

/**
 * Optional fields on a server-sent event beyond its data payload.
 */
export type ServerSentEventOptions = {
    /**
     * The event type — dispatched client-side to
     * `addEventListener(event, ...)` instead of the default `message`
     * listener. Must not contain line breaks.
     */
    readonly event?: string;

    /**
     * The event id. The browser remembers the last id it received and
     * echoes it back on reconnect as the `Last-Event-ID` request header
     * (read via `request.lastEventId()`), enabling resume. Must not
     * contain NUL or line breaks (WHATWG event-stream processing ignores
     * ids containing U+0000).
     */
    readonly id?: string;

    /**
     * Reconnection delay hint in whole milliseconds — sets the client's
     * `EventSource` retry interval. Must be a non-negative integer.
     */
    readonly retry?: number;
};

/**
 * An immutable server-sent event and its WHATWG event-stream serialisation
 * (https://html.spec.whatwg.org/multipage/server-sent-events.html).
 *
 * Handlers usually pass plain data to `EventStreamWriter.send(data, options)`
 * and never touch this class; construct one explicitly to reuse an event
 * value or to make the fields explicit at the call site:
 *
 *     await stream.send(ServerSentEvent.create({ price: 101.9 }, { event: "tick", id: "42" }));
 *
 * Field validation is fail-loud at construction: a malformed `id`, `event`,
 * or `retry` would corrupt the wire framing for every subsequent event on
 * the connection, so it throws `InvalidServerSentEventError` immediately.
 */
export class ServerSentEvent
{
    public static readonly displayName: string = "ServerSentEvent";

    // Matches every line-break form the event-stream grammar recognises
    // (CRLF, lone CR, lone LF) — multi-line data is split on these into one
    // `data:` line per segment so the client reassembles it losslessly.
    private static readonly LINE_BREAK_PATTERN: RegExp = /\r\n|\r|\n/;

    private readonly eventData: string;
    private readonly eventType: string | undefined;
    private readonly eventId: string | undefined;
    private readonly retryMilliseconds: number | undefined;

    private constructor(
        data: string,
        eventType: string | undefined,
        eventId: string | undefined,
        retryMilliseconds: number | undefined
    )
    {
        this.eventData = data;
        this.eventType = eventType;
        this.eventId = eventId;
        this.retryMilliseconds = retryMilliseconds;
    }

    /**
     * Create an event from a data payload. A string payload is carried
     * verbatim (line breaks become multiple `data:` lines); any other
     * value is serialised with `JSON.stringify`, so objects round-trip as
     * JSON for the client to parse.
     *
     * Values JSON cannot represent are rejected here, at construction,
     * with {@link InvalidServerSentEventError} — `undefined`, functions,
     * and symbols (which `JSON.stringify` maps to `undefined`), and
     * BigInt or circular structures (which make it throw). Fail-loud
     * before the frame reaches the wire: by the time an event is sent the
     * response headers are committed, so a deferred serialisation failure
     * would corrupt a live stream instead of surfacing at the call site.
     */
    public static create(data: unknown, options?: ServerSentEventOptions): ServerSentEvent
    {
        ServerSentEvent.validateOptions(options);

        return new ServerSentEvent(
            ServerSentEvent.serialisePayload(data),
            options?.event,
            options?.id,
            options?.retry
        );
    }

    public get data(): string
    {
        return this.eventData;
    }

    public get event(): string | undefined
    {
        return this.eventType;
    }

    public get id(): string | undefined
    {
        return this.eventId;
    }

    public get retry(): number | undefined
    {
        return this.retryMilliseconds;
    }

    /**
     * Serialise to the wire format: optional `event:` / `id:` / `retry:`
     * fields, one `data:` line per payload line, and the blank-line
     * terminator that dispatches the event client-side. Every frame this
     * produces is complete and self-delimiting, which is what makes
     * interleaved heartbeat comments safe.
     */
    public serialise(): string
    {
        const lines: string[] = [];

        if (this.eventType !== undefined)
        {
            lines.push(`event: ${this.eventType}`);
        }

        if (this.eventId !== undefined)
        {
            lines.push(`id: ${this.eventId}`);
        }

        if (this.retryMilliseconds !== undefined)
        {
            lines.push(`retry: ${this.retryMilliseconds}`);
        }

        // An empty payload still emits one empty `data:` line — the event
        // must carry a data buffer or the client dispatches nothing.
        for (const dataLine of this.eventData.split(ServerSentEvent.LINE_BREAK_PATTERN))
        {
            lines.push(`data: ${dataLine}`);
        }

        return lines.join("\n") + "\n\n";
    }

    /**
     * Serialise a comment frame (`: text`). Comments are ignored by the
     * client — the transport for heartbeats. Multi-line text becomes one
     * comment line per segment; the trailing blank line is safe because
     * every framework write is a complete frame (an empty pending data
     * buffer dispatches nothing).
     */
    public static serialiseComment(text: string): string
    {
        const lines = text
            .split(ServerSentEvent.LINE_BREAK_PATTERN)
            .map((commentLine) => `: ${commentLine}`);

        return lines.join("\n") + "\n\n";
    }

    private static serialisePayload(data: unknown): string
    {
        if (typeof data === "string")
        {
            return data;
        }

        let serialised: string | undefined;

        try
        {
            serialised = JSON.stringify(data);
        }
        catch (serialisationError)
        {
            // JSON.stringify throws for BigInt and circular structures.
            throw new InvalidServerSentEventError(
                "data",
                "must be a string or a JSON-representable value — this value cannot be represented as JSON",
                { cause: serialisationError }
            );
        }

        // JSON.stringify maps undefined, functions, and symbols to the
        // VALUE undefined (not the string "undefined").
        if (serialised === undefined)
        {
            throw new InvalidServerSentEventError(
                "data",
                `must be a string or a JSON-representable value — ${typeof data} does not serialise to JSON`
            );
        }

        return serialised;
    }

    private static validateOptions(options: ServerSentEventOptions | undefined): void
    {
        if (options === undefined)
        {
            return;
        }

        if (options.id !== undefined)
        {
            if (options.id.includes("\x00") === true)
            {
                throw new InvalidServerSentEventError("id", "must not contain the NUL character (U+0000)");
            }

            if (ServerSentEvent.LINE_BREAK_PATTERN.test(options.id) === true)
            {
                throw new InvalidServerSentEventError("id", "must not contain line breaks");
            }
        }

        if (options.event !== undefined && ServerSentEvent.LINE_BREAK_PATTERN.test(options.event) === true)
        {
            throw new InvalidServerSentEventError("event", "must not contain line breaks");
        }

        if (options.retry !== undefined)
        {
            // Safe-integer bound, not merely isInteger: everything >= 2^53
            // has already lost integer precision, and values >= 1e21
            // stringify to exponential notation ("1e+21"), which the WHATWG
            // client parser silently ignores — retry must reach the wire as
            // ASCII digits.
            if (Number.isSafeInteger(options.retry) === false || options.retry < 0)
            {
                throw new InvalidServerSentEventError(
                    "retry",
                    `must be a non-negative whole number of milliseconds within the safe-integer range — got ${String(options.retry)}`
                );
            }
        }
    }
}
