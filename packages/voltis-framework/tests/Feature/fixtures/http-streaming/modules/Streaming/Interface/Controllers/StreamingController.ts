import { Context, Controller, HttpResponse, bindController } from "#voltis/modules/Http/main";
import { StreamProbeStore } from "../../Application/Services/StreamProbeStore";

/**
 * Drives the streaming feature suites. Each action exercises one leg of the
 * assembled streaming surface end to end over a real socket: chunked bodies
 * with paced writes, SSE frames (multiline data, ids, heartbeats, reconnect
 * resume), client-disconnect propagation into `request.signal`, and the
 * HEAD-discard path where the producer must never run.
 *
 * Server-side observations that a black-box HTTP assertion cannot see are
 * recorded in {@link StreamProbeStore} under a per-test probe key (the `key`
 * query parameter) and exposed by the `probe` action as JSON.
 */
export class StreamingControllerDefinition extends Controller
{
    // Stream four paced plain-text chunks, then complete cleanly when the
    // callback resolves. The pacing gives the client-side reader a realistic
    // chance to observe multiple distinct chunks rather than one coalesced
    // buffer.
    public chunks(context: Context): HttpResponse
    {
        return context.response.stream(async (stream) =>
        {
            for (const chunk of ["alpha-", "beta-", "gamma-", "delta"])
            {
                await stream.write(chunk);
                await Bun.sleep(25);
            }
        }, { contentType: "text/plain" });
    }

    // Long-running stream that records what it observes: producer start, and
    // any `request.signal` abort with its reason message. The producer writes
    // one chunk then parks (abort-aware, bounded) so the client can abort
    // mid-stream and the test can prove the disconnect reached userland.
    public watchAbort(context: Context): HttpResponse
    {
        const probeKey = this.probeKey(context);
        StreamProbeStore.recordArmed(probeKey);

        return context.response.stream(async (stream) =>
        {
            StreamProbeStore.recordProducerStarted(probeKey);

            stream.signal.addEventListener("abort", () =>
            {
                StreamProbeStore.recordAbortReason(probeKey, this.describeReason(stream.signal.reason));
            }, { once: true });

            await stream.write("first-chunk");
            await this.waitForAbortOrTimeout(stream.signal, 5000);
        }, { contentType: "text/plain" });
    }

    // Streaming route used for the HEAD-discard proof: records that the
    // handler armed the stream, and separately whether the producer ever ran.
    // For HEAD the kernel discards the body, so the producer must never start.
    public headProbe(context: Context): HttpResponse
    {
        const probeKey = this.probeKey(context);
        StreamProbeStore.recordArmed(probeKey);

        return context.response.stream(async (stream) =>
        {
            StreamProbeStore.recordProducerStarted(probeKey);
            await stream.write("streamed-payload-a");
            await stream.write("streamed-payload-b");
        }, { contentType: "text/plain" });
    }

    // A producer that crashes before writing anything — the failure that must
    // reach the client as a failed transfer, never as a complete, empty body.
    public failBeforeFirstChunk(context: Context): HttpResponse
    {
        return context.response.stream(async () =>
        {
            throw new Error("The producer failed before writing its first chunk.");
        }, { contentType: "text/plain" });
    }

    // A plain buffered JSON route on the same app — streaming is opt-in, so
    // ordinary responses must keep round-tripping untouched.
    public buffered(context: Context): HttpResponse
    {
        return context.response.json({ ok: true, kind: "buffered" });
    }

    // Consume the request body via bodyStream(), recording every chunk's
    // size, the final bytesRead tally, any caught failure (rethrown so the
    // kernel's real dispatch handles it), and whether the drain completed.
    // Serves both the uncapped upload route and the 8 KiB-capped one — the
    // cap is route registration, not handler logic. `pauseMs` pauses after
    // every chunk, making a slow reader that Bun takes bytes off the socket
    // ahead of.
    public async upload(context: Context): Promise<HttpResponse>
    {
        const probeKey = this.probeKey(context);
        const pauseAfterChunkMs = this.pauseAfterChunkMs(context);
        StreamProbeStore.recordArmed(probeKey);

        context.request.signal.addEventListener("abort", () =>
        {
            StreamProbeStore.recordAbortReason(probeKey, this.describeReason(context.request.signal.reason));
        }, { once: true });

        const bodyStream = context.request.bodyStream();

        try
        {
            for await (const chunk of bodyStream)
            {
                StreamProbeStore.recordUploadChunk(probeKey, chunk.byteLength);

                if (pauseAfterChunkMs > 0)
                {
                    await Bun.sleep(pauseAfterChunkMs);
                }
            }
        }
        catch (error)
        {
            StreamProbeStore.recordUploadError(probeKey, this.describeReason(error));
            throw error;
        }
        finally
        {
            StreamProbeStore.recordUploadBytesRead(probeKey, bodyStream.bytesRead);
        }

        StreamProbeStore.recordUploadCompleted(probeKey);

        return context.response.json({
            receivedBytes: bodyStream.bytesRead,
            chunkCount: StreamProbeStore.snapshot(probeKey).uploadChunkSizes.length,
        });
    }

    // Open the streamed mode without ever reading it, then respond with an
    // ordinary buffered body — the armed-but-unconsumed shape.
    public uploadUnconsumed(context: Context): HttpResponse
    {
        context.request.bodyStream();

        return context.response.json({ opened: true });
    }

    // Expose the probe record for a key as JSON so tests can assert on
    // server-side observations after the wire connection is gone.
    public probe(context: Context): HttpResponse
    {
        return context.response.json(StreamProbeStore.snapshot(this.probeKey(context)));
    }

    // SSE with heartbeats disabled per-route: two deterministic frames (one
    // with multiline data, one with a JSON payload), then a clean close — the
    // whole body is exact and byte-stable for the test to pin.
    public sseMultiline(context: Context): HttpResponse
    {
        return context.response.eventStream(async (stream) =>
        {
            await stream.send("line-one\nline-two\nline-three", { event: "report", id: "report-7" });
            await stream.send({ status: "done" }, { event: "summary", id: "report-8" });
            stream.close();
        }, { heartbeatIntervalMs: 0 });
    }

    // SSE that deliberately does NOT override the heartbeat interval, so the
    // fixture's config value (120 ms) drives the comment frames — proving the
    // config → kernel → server → response threading. The producer sends one
    // event then stays quiet (abort-aware, bounded) while heartbeats tick.
    public sseQuietHeartbeat(context: Context): HttpResponse
    {
        return context.response.eventStream(async (stream) =>
        {
            await stream.send("listening", { id: "hb-1" });
            await this.waitForAbortOrTimeout(stream.signal, 5000);
        });
    }

    // SSE reconnect-resume: reads `request.lastEventId()` (recording it in the
    // probe), then sends three sequentially-numbered events starting after the
    // last id the client saw — or from 1 on a fresh connection.
    public sseResume(context: Context): HttpResponse
    {
        const probeKey = this.probeKey(context);
        const lastEventId = context.request.lastEventId();
        StreamProbeStore.recordLastEventId(probeKey, lastEventId);

        const startFrom = lastEventId === null ? 1 : Number.parseInt(lastEventId, 10) + 1;

        return context.response.eventStream(async (stream) =>
        {
            for (let sequence = startFrom; sequence < startFrom + 3; sequence += 1)
            {
                await stream.send(`update-${sequence}`, { event: "update", id: String(sequence) });
            }

            stream.close();
        }, { heartbeatIntervalMs: 0 });
    }

    // SSE with heartbeats disabled that stays COMPLETELY quiet for 40 s —
    // longer than the server's idle timeout, which closes a quiet connection
    // after 33 to 36 s — then sends a final event.
    // Only reachable by the slow-gated idle-survival test; proves the server
    // disables the idle timeout for streamed responses.
    public sseIdle(context: Context): HttpResponse
    {
        return context.response.eventStream(async (stream) =>
        {
            await stream.send("open", { id: "idle-1" });
            await this.waitForAbortOrTimeout(stream.signal, 40_000);

            if (stream.signal.aborted === false)
            {
                await stream.send("survived", { id: "idle-2" });
            }

            stream.close();
        }, { heartbeatIntervalMs: 0 });
    }

    // The `pauseMs` query value as a whole number of milliseconds; anything
    // absent or unusable means no pause.
    private pauseAfterChunkMs(context: Context): number
    {
        const pauseMs = Number(context.request.query.get("pauseMs"));

        return Number.isSafeInteger(pauseMs) && pauseMs > 0 ? pauseMs : 0;
    }

    private probeKey(context: Context): string
    {
        const value = context.request.query.get("key");

        return typeof value === "string" && value.length > 0 ? value : "unkeyed";
    }

    private describeReason(reason: unknown): string
    {
        return reason instanceof Error ? reason.message : String(reason);
    }

    // Resolve when the signal aborts or the bounded timeout elapses —
    // whichever comes first. The timer is always cleared so a finished route
    // never leaves a pending timeout pinning the event loop.
    private waitForAbortOrTimeout(signal: AbortSignal, timeoutMs: number): Promise<void>
    {
        return new Promise<void>((resolve) =>
        {
            if (signal.aborted === true)
            {
                resolve();
                return;
            }

            const timer = setTimeout(() =>
            {
                resolve();
            }, timeoutMs);

            signal.addEventListener("abort", () =>
            {
                clearTimeout(timer);
                resolve();
            }, { once: true });
        });
    }
}

export const StreamingController = bindController(StreamingControllerDefinition);
