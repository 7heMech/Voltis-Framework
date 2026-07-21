import type { StreamedResponseBody } from "@voltis/modules/Http/Streaming/StreamedResponseBody";
import { StreamClosedError } from "@voltis/modules/Http/Streaming/Errors/StreamClosedError";

/**
 * The chunk writer handed to a `response.stream()` callback. Framework-
 * constructed (exported as a type only — instances always come from the
 * framework, mirroring `Redirector`):
 *
 *     return context.response.stream(async (stream) =>
 *     {
 *         for await (const row of exportRows())
 *         {
 *             await stream.write(serialiseCsvRow(row));
 *         }
 *     }, { contentType: "text/csv" });
 *
 * `write()` is backpressure-gated — it resolves once the client has
 * consumed enough that the next chunk should be produced, so a fast
 * producer cannot buffer unboundedly. The stream auto-closes when the
 * callback resolves; `close()` is for explicit early termination.
 * Writing after the stream has ended throws {@link StreamClosedError} —
 * observe {@link signal} (aborts on client disconnect) or check
 * {@link closed} to stop cleanly.
 */
export class StreamWriter
{
    public static readonly displayName: string = "StreamWriter";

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
     * Write one chunk. Strings are encoded as UTF-8; `Uint8Array` chunks
     * pass through unchanged. Resolves when the consumer is ready for
     * more; throws {@link StreamClosedError} once the stream has ended.
     */
    public write(chunk: string | Uint8Array): Promise<void>
    {
        if (this.engine.isEnded === true)
        {
            throw new StreamClosedError();
        }

        return this.engine.writeChunk(chunk);
    }

    /**
     * End the stream cleanly before the callback resolves. Idempotent.
     */
    public close(): void
    {
        this.engine.closeFromWriter();
    }

    /**
     * Whether the stream has ended — by `close()`, callback completion,
     * or client disconnect.
     */
    public get closed(): boolean
    {
        return this.engine.isEnded;
    }

    /**
     * The request's composite disconnect signal — the SAME instance as
     * `context.request.signal`. Pass it upstream (`fetch(url, { signal })`)
     * so abandoned requests stop their upstream work.
     */
    public get signal(): AbortSignal
    {
        return this.engine.signal;
    }
}
