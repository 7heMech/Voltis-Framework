import type { StreamedResponseBody } from "@voltis/modules/Http/Streaming/StreamedResponseBody";
import { ServerSentEvent } from "@voltis/modules/Http/Streaming/ServerSentEvent";
import type { ServerSentEventOptions } from "@voltis/modules/Http/Streaming/ServerSentEvent";
import { EventStreamClosedError } from "@voltis/modules/Http/Streaming/Errors/EventStreamClosedError";

/**
 * The server-sent event writer handed to a `response.eventStream()`
 * callback. Framework-constructed (exported as a type only — instances
 * always come from the framework, mirroring `Redirector`):
 *
 *     return context.response.eventStream(async (stream) =>
 *     {
 *         await stream.send("connected");                                  // bare data frame
 *         await stream.send({ price: 101.4 }, { event: "tick", id: "1" }); // JSON payload + type + id
 *         await stream.comment("checkpoint");                              // ignored by clients
 *         stream.close();
 *     });
 *
 * Every `send()` writes one complete, self-delimiting WHATWG event frame.
 * The stream auto-closes when the callback resolves; `close()` is for
 * explicit early termination. Sending after the stream has ended throws
 * {@link EventStreamClosedError} — observe {@link signal} (aborts on
 * client disconnect, failed heartbeat, or native abort) to stop cleanly,
 * as the canonical LLM-relay loop does:
 *
 *     const completion = await llm.stream(prompt, { signal: stream.signal });
 *     for await (const token of completion)
 *     {
 *         await stream.send({ token }, { event: "token" });
 *     }
 */
export class EventStreamWriter
{
    public static readonly displayName: string = "EventStreamWriter";

    private readonly engine: StreamedResponseBody;

    /**
     * Framework-internal — writers are constructed by the stream engine
     * and handed to the producer callback; userland never constructs one.
     */
    public constructor(engine: StreamedResponseBody)
    {
        this.engine = engine;
    }

    /**
     * Send one event. Pass a prebuilt {@link ServerSentEvent}, or a data
     * payload with options — a string payload is carried verbatim, any
     * other value is serialised as JSON. Resolves when the consumer is
     * ready for more; throws {@link EventStreamClosedError} once the
     * stream has ended.
     */
    public send(event: ServerSentEvent): Promise<void>;
    public send(data: unknown, options?: ServerSentEventOptions): Promise<void>;
    public send(eventOrData: ServerSentEvent | unknown, options?: ServerSentEventOptions): Promise<void>
    {
        if (this.engine.isEnded === true)
        {
            throw new EventStreamClosedError();
        }

        const event = eventOrData instanceof ServerSentEvent
            ? eventOrData
            : ServerSentEvent.create(eventOrData, options);

        return this.engine.writeChunk(event.serialise());
    }

    /**
     * Send a comment frame (`: text`) — ignored by clients, visible on the
     * wire. Useful as a manual keep-alive or an in-band marker; the
     * framework's automatic heartbeats use the same mechanism.
     */
    public comment(text: string): Promise<void>
    {
        if (this.engine.isEnded === true)
        {
            throw new EventStreamClosedError();
        }

        return this.engine.writeChunk(ServerSentEvent.serialiseComment(text));
    }

    /**
     * End the event stream cleanly before the callback resolves.
     * Idempotent. This is the single terminal write path for a deliberate
     * close.
     */
    public close(): void
    {
        // TODO (graceful shutdown): a shutdown drain will want to send a
        // final retry/comment frame before close — keep close() the single
        // terminal write path.
        this.engine.closeFromWriter();
    }

    /**
     * Whether the stream has ended — by `close()`, callback completion,
     * client disconnect, or heartbeat failure.
     */
    public get closed(): boolean
    {
        return this.engine.isEnded;
    }

    /**
     * The request's composite disconnect signal — the SAME instance as
     * `context.request.signal`. Pass it upstream (an LLM client, `fetch`)
     * so an abandoned stream cancels the paid upstream call immediately.
     */
    public get signal(): AbortSignal
    {
        return this.engine.signal;
    }
}
