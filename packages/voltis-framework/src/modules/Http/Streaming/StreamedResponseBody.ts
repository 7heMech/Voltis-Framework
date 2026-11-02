import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ScopeFailureReason, ScopeOutcome } from "@voltis/modules/Container/Types/ScopeOutcome";
import { RequestAbortClassifier } from "@voltis/modules/Http/ExceptionHandling/RequestAbortClassifier";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import { EventStreamHeartbeat } from "@voltis/modules/Http/Streaming/EventStreamHeartbeat";
import { EventStreamWriter } from "@voltis/modules/Http/Streaming/EventStreamWriter";
import { StreamWriter } from "@voltis/modules/Http/Streaming/StreamWriter";
import { StreamClosedError } from "@voltis/modules/Http/Streaming/Errors/StreamClosedError";
import { log } from "@voltis/modules/Logging/Helpers/log";

/**
 * A user producer driving a raw streamed response. Receives the writer at
 * stream start; the stream auto-closes when the returned promise resolves.
 */
export type StreamCallback = (stream: StreamWriter) => void | Promise<void>;

/**
 * A user producer driving a server-sent event stream. Receives the event
 * writer at stream start; the stream auto-closes when the returned promise
 * resolves.
 */
export type EventStreamCallback = (stream: EventStreamWriter) => void | Promise<void>;

/**
 * The engine behind `response.stream()` and `response.eventStream()` —
 * builds the `ReadableStream` set as the response body and owns the entire
 * stream lifecycle: lazy producer start, backpressure, heartbeats,
 * disconnect propagation into the {@link RequestAbortBroker}, and
 * mid-stream error containment.
 *
 * Lifecycle contract (the load-bearing decisions):
 *
 *   - **The producer is lazy.** WHATWG runs `start()` at stream
 *     *construction*, so laziness is implemented by starting the producer
 *     (and heartbeat) on the FIRST `pull()` — which Bun only issues once it
 *     begins consuming the returned `Response`. A body discarded before
 *     then (HEAD, 304, error reset) runs no user code and schedules no
 *     timer.
 *   - **The producer inherits the request scope.** The frame active when
 *     the stream is armed (inside the handler) is captured and explicitly
 *     re-entered around the producer's start, so request-scoped facades
 *     and the per-request instance store stay reachable for the stream's
 *     whole life. Explicit by design: Bun 1.4.2 happens to restore the
 *     construction-time async context around underlying-source callbacks,
 *     but no spec mandates that, and this contract must not hang on an
 *     undocumented engine nicety. The kernel keeps the request's store
 *     live until the stream settles by handing its disposal to
 *     {@link onRequestSettled}.
 *   - **Mid-stream errors cannot become error responses.** By the time the
 *     producer runs, the status line and headers are committed — an HTTP
 *     fundamental, not a kernel gap. A producer failure is logged ONCE
 *     here (the kernel's handlers structurally never see it) and the
 *     stream is terminated with `controller.error()`, which on HTTP/1.1
 *     chunked transfer ends the connection without the terminal chunk —
 *     detectable truncation, never a fake-complete body.
 *   - **Only disconnect-class events abort the request signal** (consumer
 *     cancellation, heartbeat write failure — plus the native signal wired
 *     in the broker). A producer's own crash does NOT abort it: the signal
 *     means "the client is gone", and firing userland disconnect cleanup
 *     for a server-side bug would conflate the two.
 *   - **Every terminal state releases the broker exactly once** and clears
 *     the heartbeat — the invariants the server's active-request registry
 *     leans on: broker release is what untracks an in-flight request, and
 *     `endForServerShutdown()` is one more terminal state obeying them.
 */
export class StreamedResponseBody
{
    public static readonly displayName: string = "StreamedResponseBody";

    /**
     * The sentinel cancellation reason used when the FRAMEWORK discards a
     * pending stream body (HEAD, 304 conversion, error-path reset, or a
     * body-replacing helper). Compared by identity in `handleCancel` — a
     * discard tears the stream down but is NOT a client disconnect, so the
     * request signal is released without being aborted.
     */
    public static readonly bodyDiscardedReason: DOMException = new DOMException(
        "The response body was discarded before send (HEAD, 304, reset, or body replacement).",
        "AbortError"
    );

    private static readonly textEncoder: TextEncoder = new TextEncoder();

    private readonly broker: RequestAbortBroker;
    private readonly runUserProducer: () => Promise<void>;
    private readonly heartbeat: EventStreamHeartbeat | null;
    private readonly readableStream: ReadableStream<Uint8Array>;
    private controller: ReadableStreamDefaultController<Uint8Array> | null;
    private relaySource: ReadableStream<Uint8Array | string> | null;
    // Structural type deliberately minimal: teardown only ever cancels the
    // reader, and naming a concrete reader type here trips the divergence
    // between Bun's global ReadableStreamDefaultReader and the web-streams
    // one (they disagree on Bun's readMany extension).
    private relayReader: { cancel(reason?: unknown): Promise<void> } | null;
    private pendingPullResolvers: Array<() => void>;
    private producerStarted: boolean;
    private ended: boolean;
    // The request-scope frame active when the stream was armed (inside the
    // handler on real traffic; null for hand-built responses armed outside
    // any scope). Re-entered around the producer's lazy start.
    private readonly capturedRequestScopeFrame: RequestScopeFrame | null;
    // How this engine ended the request — null until one of its terminal
    // paths does, and for good when the body was discarded and something
    // else ended the request.
    private requestOutcome: ScopeOutcome | null;

    private constructor(
        broker: RequestAbortBroker,
        heartbeat: EventStreamHeartbeat | null,
        buildProducer: (engine: StreamedResponseBody) => () => Promise<void>
    )
    {
        this.broker = broker;
        this.heartbeat = heartbeat;
        this.controller = null;
        this.relaySource = null;
        this.relayReader = null;
        this.pendingPullResolvers = [];
        this.producerStarted = false;
        this.ended = false;
        this.requestOutcome = null;
        this.capturedRequestScopeFrame = RequestScope.currentFrame();
        this.runUserProducer = buildProducer(this);
        this.readableStream = this.buildReadable();
    }

    /**
     * Build the engine for `response.stream(callback)` — a raw chunk
     * producer driving a {@link StreamWriter}.
     */
    public static forCallback(callback: StreamCallback, broker: RequestAbortBroker): StreamedResponseBody
    {
        return new StreamedResponseBody(broker, null, (engine) =>
        {
            const writer = new StreamWriter(engine);
            return async () =>
            {
                await callback(writer);
            };
        });
    }

    /**
     * Build the engine for `response.stream(readable)` — relaying an
     * existing `ReadableStream` (e.g. an upstream fetch body) through the
     * framework lifecycle, so consumer cancellation still propagates into
     * the request signal and back up to the relayed source.
     */
    public static forSource(source: ReadableStream<Uint8Array | string>, broker: RequestAbortBroker): StreamedResponseBody
    {
        const engine = new StreamedResponseBody(broker, null, (boundEngine) =>
        {
            return async () =>
            {
                await boundEngine.relayFromSource(source);
            };
        });

        engine.relaySource = source;
        return engine;
    }

    /**
     * Build the engine for `response.eventStream(callback)` — an SSE
     * producer driving an {@link EventStreamWriter}, with heartbeat comment
     * frames scheduled from stream start. A non-positive interval disables
     * heartbeats.
     */
    public static forEventStream(
        callback: EventStreamCallback,
        broker: RequestAbortBroker,
        heartbeatIntervalMs: number
    ): StreamedResponseBody
    {
        let engineReference: StreamedResponseBody | null = null;

        const heartbeat = new EventStreamHeartbeat(heartbeatIntervalMs, () =>
        {
            engineReference?.writeHeartbeatFrame();
        });

        const engine = new StreamedResponseBody(broker, heartbeat, (boundEngine) =>
        {
            const writer = new EventStreamWriter(boundEngine);
            return async () =>
            {
                await callback(writer);
            };
        });

        engineReference = engine;
        return engine;
    }

    /**
     * The `ReadableStream` to set as the response body.
     */
    public get readable(): ReadableStream<Uint8Array>
    {
        return this.readableStream;
    }

    /**
     * Whether the stream has reached a terminal state (closed, cancelled,
     * or errored). Writers consult this before writing.
     */
    public get isEnded(): boolean
    {
        return this.ended;
    }

    /**
     * Whether this engine drives a server-sent event stream. Derived from
     * the heartbeat, which {@link forEventStream} always constructs (even
     * at interval 0, where it never ticks) — the shutdown drain uses this
     * to tell open-ended event streams (ended proactively, closed cleanly)
     * from finite streams (given the drain window, then errored).
     */
    public get isEventStream(): boolean
    {
        return this.heartbeat !== null;
    }

    /**
     * The request's composite abort signal — surfaced on the writers so a
     * producer can pass it upstream (`fetch(url, { signal })`) and observe
     * disconnect without reaching back to the request object.
     */
    public get signal(): AbortSignal
    {
        return this.broker.signal;
    }

    /**
     * Observe the request's terminal point: the listener fires exactly
     * once, when the underlying abort broker is released — or immediately
     * when it already has been. For a stream still backing the response
     * that IS its settlement: producer completion, an explicit writer
     * close, consumer cancellation (client disconnect), a heartbeat write
     * failure, a producer failure, or the shutdown drain. A
     * framework-DISCARDED engine (HEAD, 304, reset, body replacement) no
     * longer backs the response and its request lives on — the listener
     * then fires when the request itself ends, at the replacement body's
     * own terminal state.
     *
     * This is the seam the kernel hands request-scope store disposal to
     * for streamed responses, and the hook for modules holding
     * per-request resources (e.g. a database session) that must be
     * released when a stream outlives the handler.
     *
     * The listener receives how the stream ended the request: completed
     * on producer completion or an explicit close; failed on a producer
     * failure (`producer-failed`), a consumer cancellation or a failed
     * heartbeat (`disconnected`), or the shutdown drain (`shutdown`). A
     * producer failure after the signal fired reports the abort that
     * caused it. A release this engine did not make — its body was
     * discarded (a HEAD answer, a 304, a replaced body) and whoever owns
     * the replacement ended the request — reports completed: the stream
     * has no failure of its own to report.
     */
    public onRequestSettled(settledListener: (streamOutcome: ScopeOutcome) => void): void
    {
        this.broker.onRelease(() =>
        {
            settledListener(this.requestOutcome ?? { outcome: "completed" });
        });
    }

    /**
     * Write one chunk, gated on consumer backpressure: resolves once the
     * consumer has pulled again whenever the internal queue is full, so a
     * fast producer cannot buffer unboundedly against a slow client.
     */
    public async writeChunk(chunk: string | Uint8Array): Promise<void>
    {
        if (this.ended === true || this.controller === null)
        {
            throw new StreamClosedError();
        }

        this.controller.enqueue(StreamedResponseBody.toBytes(chunk));

        if (this.ended === false && (this.controller.desiredSize ?? 1) <= 0)
        {
            await new Promise<void>((resolve) =>
            {
                this.pendingPullResolvers.push(resolve);
            });
        }
    }

    /**
     * Explicit early termination from a writer's `close()`. Idempotent. A
     * deliberately ended stream IS complete, so this closes cleanly (the
     * terminal chunk is sent) — contrast with the producer-failure path.
     */
    public closeFromWriter(): void
    {
        if (this.ended === true)
        {
            return;
        }

        this.markEnded();
        this.controller?.close();
        this.releaseRequest({ outcome: "completed" });
    }

    /**
     * Terminal transition for a graceful server shutdown, invoked by the
     * active-request registry's drain fan-out. Aborts the request signal
     * with the shared server-shutdown sentinel (so the producer's upstream
     * work stops), then ends the wire by stream kind:
     *
     *   - **Event streams close cleanly** after a best-effort final comment
     *     frame — SSE is open-ended by design, a clean close is a complete
     *     response, and `EventSource` clients auto-reconnect (landing on
     *     the replacement process after a deploy).
     *   - **Finite streams are errored**, never closed: a download cut off
     *     mid-body must surface as detectable truncation, not be stamped
     *     complete (the same doctrine as a mid-stream producer failure).
     *
     * Idempotent past any terminal state, and releases the broker exactly
     * once like every other terminal path.
     */
    public endForServerShutdown(): void
    {
        if (this.ended === true)
        {
            return;
        }

        const closesCleanly = this.isEventStream;

        this.markEnded();
        this.broker.abortForServerShutdown();
        this.cancelRelaySource(this.broker.signal.reason);

        try
        {
            if (closesCleanly === true)
            {
                // Only a consumed stream has a client to receive the frame;
                // an armed-but-unread body just closes.
                if (this.producerStarted === true)
                {
                    this.controller?.enqueue(StreamedResponseBody.toBytes(": server shutting down\n\n"));
                }

                this.controller?.close();
            }
            else
            {
                this.controller?.error(this.broker.signal.reason);
            }
        }
        catch (controllerError)
        {
            // The controller was already closed or errored — the stream is
            // finished either way; record the race rather than swallow it.
            log().channel("HTTP").debug(
                "Ending a response stream for shutdown found its controller already terminal — nothing further to tear down.",
                {
                    ...this.describeRequestForLog(),
                    error: controllerError instanceof Error ? controllerError.message : String(controllerError),
                }
            );
        }

        this.releaseRequest({ outcome: "failed", reason: "shutdown" });
    }

    /**
     * Heartbeat tick — enqueues a comment frame WITHOUT backpressure
     * gating (a stalled consumer must still receive liveness probes; the
     * enqueue itself is what detects a dead connection). A throwing
     * enqueue means the connection is gone without a cancellation having
     * fired: abort the request signal for heartbeat failure and tear down.
     */
    public writeHeartbeatFrame(): void
    {
        if (this.ended === true || this.producerStarted === false || this.controller === null)
        {
            return;
        }

        try
        {
            this.controller.enqueue(StreamedResponseBody.toBytes(": heartbeat\n\n"));
        }
        catch (enqueueError)
        {
            this.markEnded();
            this.broker.abortForHeartbeatFailure();
            this.cancelRelaySource(this.broker.signal.reason);

            try
            {
                this.controller.error(enqueueError);
            }
            catch (controllerError)
            {
                // Routine: an enqueue that failed usually means the
                // controller is already terminal.
                log().channel("HTTP").debug(
                    "Erroring a response stream after a failed heartbeat found its controller already terminal — nothing further to tear down.",
                    {
                        ...this.describeRequestForLog(),
                        error: controllerError instanceof Error ? controllerError.message : String(controllerError),
                    }
                );
            }

            this.releaseRequest({ outcome: "failed", reason: "disconnected" });
        }
    }

    private buildReadable(): ReadableStream<Uint8Array>
    {
        // Assigned via named function properties (not shorthand methods),
        // per the object-literal style rule.
        return new ReadableStream<Uint8Array>({
            start: (controller: ReadableStreamDefaultController<Uint8Array>): void =>
            {
                // WHATWG runs start() at CONSTRUCTION time (while the
                // handler is still assembling the response) — so only the
                // controller is captured here. The producer starts on the
                // first pull, which arrives with the first actual read.
                this.controller = controller;
            },
            pull: (): void =>
            {
                if (this.producerStarted === false)
                {
                    this.producerStarted = true;
                    this.heartbeat?.start();
                    void this.startProducerWithinCapturedRequestScope();
                }

                this.wakePendingWriters();
            },
            cancel: (reason: unknown): void =>
            {
                this.handleCancel(reason);
            },
        }, {
            // highWaterMark 0 is what makes the lazy-producer contract real.
            // At the default of 1, the spec issues an eager PREFILL pull()
            // one microtask after construction (desiredSize > 0 — no reader
            // required), which would start the producer and heartbeat for
            // every armed stream, including bodies later discarded unread
            // (HEAD, 304, error reset). At 0, the first pull() only fires
            // for an actual read request, i.e. genuine consumption. The
            // backpressure gate in writeChunk is unaffected: it always
            // enqueues, then waits whenever desiredSize <= 0.
            highWaterMark: 0,
        });
    }

    /**
     * Start the producer inside the request-scope frame captured when the
     * stream was armed, so its entire async graph — every chunk write,
     * every awaited continuation — observes the request's frame and can
     * resolve request-scoped services. With no captured frame (hand-built
     * responses, arming outside any scope) the producer runs frameless,
     * exactly as a plain call would.
     */
    private startProducerWithinCapturedRequestScope(): Promise<void>
    {
        if (this.capturedRequestScopeFrame === null)
        {
            return this.runProducer();
        }

        return RequestScope.run(this.capturedRequestScopeFrame, () => this.runProducer());
    }

    private async runProducer(): Promise<void>
    {
        try
        {
            await this.runUserProducer();
            this.completeFromProducer();
        }
        catch (producerError)
        {
            this.failFromProducer(producerError);
        }
    }

    private completeFromProducer(): void
    {
        // Already ended: the writer closed explicitly, the consumer
        // cancelled, or a heartbeat failure tore down — nothing left to do.
        if (this.ended === true)
        {
            return;
        }

        this.markEnded();
        this.controller?.close();
        this.releaseRequest({ outcome: "completed" });
    }

    private failFromProducer(producerError: unknown): void
    {
        // A rejection after the stream already ended is the canonical
        // post-teardown unwind: an upstream fetch aborted by the shared
        // signal, a write racing a disconnect, or a write after an explicit
        // close — terminate quietly either way.
        if (this.ended === true)
        {
            log().channel("HTTP").debug(
                "Streamed response producer rejected after the stream had already ended — terminating quietly.",
                { ...this.describeRequestForLog() }
            );
            return;
        }

        this.markEnded();

        // The single log entry for this failure: the kernel's exception
        // layers are structurally off the stack once the response is
        // committed, so the engine is the sole reporter (single-log rule).
        if (this.broker.isAborted === true)
        {
            log().channel("HTTP").debug(
                "Streamed response producer rejected after the client disconnected — terminating quietly.",
                { ...this.describeRequestForLog() }
            );
        }
        else
        {
            log().channel("HTTP").error(
                "Streamed response producer failed after headers were sent — terminating the stream. " +
                "The client sees a truncated body; the committed status cannot be changed.",
                {
                    ...this.describeRequestForLog(),
                    error: producerError instanceof Error ? producerError.message : String(producerError),
                    stack: producerError instanceof Error ? producerError.stack : undefined,
                }
            );
        }

        try
        {
            // error(), never close(): closing would stamp a truncated body
            // as complete. Erroring ends the chunked stream without the
            // terminal chunk, so clients and proxies can detect truncation.
            this.controller?.error(producerError);
        }
        catch (controllerError)
        {
            log().channel("HTTP").debug(
                "Erroring a response stream after its producer failed found its controller already terminal — nothing further to tear down.",
                {
                    ...this.describeRequestForLog(),
                    error: controllerError instanceof Error ? controllerError.message : String(controllerError),
                }
            );
        }

        this.releaseRequest({ outcome: "failed", reason: this.producerFailureReason() });
    }

    /**
     * Why a producer failure ended the request. A producer that failed
     * because the signal fired (an upstream fetch it aborted) is the
     * signal's cause — the client going away, or the shutdown drain —
     * not a fault of its own.
     */
    private producerFailureReason(): ScopeFailureReason
    {
        if (this.broker.isAborted === false)
        {
            return "producer-failed";
        }

        return RequestAbortClassifier.abortFailureReason(this.broker.signal);
    }

    private handleCancel(reason: unknown): void
    {
        if (this.ended === true)
        {
            return;
        }

        const isFrameworkDiscard = reason === StreamedResponseBody.bodyDiscardedReason;

        this.markEnded();
        this.cancelRelaySource(reason);

        if (isFrameworkDiscard === true)
        {
            // A framework discard (HEAD, 304, reset, body replacement)
            // ends THIS stream, not the request — the response lives on
            // with a replacement body, so the broker stays unreleased:
            // it remains the request's abort authority (a re-armed stream
            // still needs client-disconnect delivery) and stays tracked
            // by the shutdown drain. Whoever owns the replacement
            // releases — the server's buffered branch, or a re-armed
            // engine at its own terminal state.
            return;
        }

        // Consumer-side cancellation — Bun's guaranteed client disconnect
        // path.
        this.broker.abortForClientDisconnect();
        this.releaseRequest({ outcome: "failed", reason: "disconnected" });
    }

    /**
     * Record how this engine ended the request, then release the broker.
     * Every terminal path marks the stream ended first, so this runs at
     * most once per engine.
     */
    private releaseRequest(outcome: ScopeOutcome): void
    {
        this.requestOutcome = outcome;
        this.broker.release();
    }

    private async relayFromSource(source: ReadableStream<Uint8Array | string>): Promise<void>
    {
        const reader = source.getReader();
        this.relayReader = reader;

        try
        {
            while (true)
            {
                const { done, value } = await reader.read();

                if (done === true || this.ended === true)
                {
                    break;
                }

                if (value === undefined)
                {
                    // { done: false, value: undefined } violates the
                    // source's chunk contract (Uint8Array | string). Never
                    // treat it as completion — throwing routes it through
                    // failFromProducer, so an out-of-contract source ends
                    // as detectable truncation, not a fake-complete body.
                    throw new TypeError(
                        "Relayed source produced an undefined chunk — relayed streams must yield Uint8Array or string chunks."
                    );
                }

                await this.writeChunk(value);
            }
        }
        finally
        {
            this.relayReader = null;
            reader.releaseLock();
        }
    }

    private cancelRelaySource(reason: unknown): void
    {
        // While the relay loop is running the source is locked, so
        // cancellation must go through its reader (which also resolves the
        // loop's pending read as done). Before the loop has started — the
        // producer is lazy — the source is unlocked and cancelled directly.
        if (this.relayReader !== null)
        {
            void this.relayReader.cancel(reason).catch((cancelError: unknown) =>
            {
                this.logRelaySourceCancelFailure(cancelError);
            });
            return;
        }

        if (this.relaySource !== null && this.relaySource.locked === false)
        {
            const source = this.relaySource;
            this.relaySource = null;
            void source.cancel(reason).catch((cancelError: unknown) =>
            {
                this.logRelaySourceCancelFailure(cancelError);
            });
        }
    }

    /**
     * Cancelling the upstream rejects when it has already errored or when
     * its own cancel fails; the response stream has ended either way, so
     * the failure is recorded at debug level rather than raised.
     */
    private logRelaySourceCancelFailure(cancelError: unknown): void
    {
        log().channel("HTTP").debug(
            "Cancelling a relayed upstream source failed — the response stream has ended either way.",
            {
                ...this.describeRequestForLog(),
                error: cancelError instanceof Error ? cancelError.message : String(cancelError),
            }
        );
    }

    private markEnded(): void
    {
        this.ended = true;
        this.heartbeat?.stop();
        this.wakePendingWriters();
    }

    private wakePendingWriters(): void
    {
        if (this.pendingPullResolvers.length === 0)
        {
            return;
        }

        const resolvers = this.pendingPullResolvers;
        this.pendingPullResolvers = [];

        for (const resolve of resolvers)
        {
            resolve();
        }
    }

    private describeRequestForLog(): { method?: string; url?: string }
    {
        const described = this.broker.describeRequest();

        if (described === null)
        {
            return {};
        }

        return { method: described.method, url: described.url };
    }

    private static toBytes(chunk: string | Uint8Array): Uint8Array
    {
        // UTF-8 at the boundary, per the framework-wide encoding invariant.
        return typeof chunk === "string" ? StreamedResponseBody.textEncoder.encode(chunk) : chunk;
    }
}
