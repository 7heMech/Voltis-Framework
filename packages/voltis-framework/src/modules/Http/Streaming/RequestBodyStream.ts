import { PayloadTooLargeException } from "@voltis/modules/Http/Exceptions/PayloadTooLargeException";
import type { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import { log } from "@voltis/modules/Logging/Helpers/log";

// Structural reader types, deliberately minimal — naming the concrete
// ReadableStreamDefaultReader type trips the divergence between Bun's
// global reader and the node:stream/web one (they disagree on Bun's
// readMany extension; see StreamedResponseBody's relayReader note).
type BodyChunkReadResult = {
    readonly done: boolean;
    readonly value?: Uint8Array | undefined;
};

type BodyChunkReader = {
    read(): Promise<BodyChunkReadResult>;
    cancel(reason?: unknown): Promise<void>;
};

/**
 * The one-shot, chunk-by-chunk reader behind `request.bodyStream()` — the
 * inbound sibling of `StreamedResponseBody`. It never exposes the native
 * request body directly: every byte flows through one guarded
 * `ReadableStream` that enforces the route's effective body-size cap per
 * chunk and folds transport failures into the framework's disconnect
 * semantics. Constructed by `HttpRequestBody.openStream()`; exported
 * type-only, so userland receives instances but never builds one.
 *
 * The contract, in brief:
 *
 * - **Lazy** — nothing is pulled off the wire until the consumer reads
 *   (`highWaterMark: 0`, so the guarded stream never prefetches a chunk
 *   nobody asked for).
 * - **Capped** — the running byte tally is checked against the
 *   kernel-armed effective limit (`.maxBodySize(...)` override or the
 *   global `http.maxBodySize`); the first chunk that pushes the tally
 *   over throws `PayloadTooLargeException` (413) and is never delivered.
 *   Bun's transport ceiling bounds streamed reads too (verified on
 *   1.4.2): it never hands over a byte past `maxRequestBodySize` and
 *   rejects the read instead, which `normaliseSourceFailure` maps to the
 *   same exception. On a route whose limit equals the ceiling that
 *   rejection always arrives first; this check enforces every limit
 *   below it.
 * - **Disconnect-aware** — a native read rejection is treated as
 *   client-disconnect evidence: the composite `RequestAbortBroker` is
 *   aborted (idempotently) and the read rejects with the canonical
 *   `request.signal.reason`, which the kernel's quiet-abort path already
 *   recognises. Each pending read also races `request.signal`, so a dead
 *   connection can never hang a `for await` even on runtimes where the
 *   native read fails to reject. The broker is never `release()`d here —
 *   release belongs to the response lifecycle.
 * - **Single consumer** — the async iterator and {@link readable} share
 *   the one guarded stream; consuming through both throws the standard
 *   WHATWG `TypeError: ReadableStream is locked`. Breaking out of a
 *   `for await` cancels the guarded stream, which cancels the native
 *   source — a consumer choosing to stop is not a disconnect, so the
 *   broker is not aborted.
 */
export class RequestBodyStream implements AsyncIterable<Uint8Array>
{
    public static readonly displayName: string = "RequestBodyStream";

    private readonly abortBroker: RequestAbortBroker;
    private readonly maxBytes: number | null;
    private readonly nativeReader: BodyChunkReader | null;
    private readonly guardedStream: ReadableStream<Uint8Array>;
    private observedByteCount: number;

    public constructor(
        nativeBody: ReadableStream<Uint8Array> | null,
        maxBytes: number | null,
        abortBroker: RequestAbortBroker
    )
    {
        this.abortBroker = abortBroker;
        this.maxBytes = maxBytes;
        // Locking the native body up front makes this instance its sole
        // consumer from the moment the streamed mode is chosen; a null
        // body (GET/HEAD) yields an empty, already-complete stream.
        this.nativeReader = nativeBody === null ? null : nativeBody.getReader();
        this.observedByteCount = 0;
        this.guardedStream = this.createGuardedStream();
    }

    /**
     * The number of bytes observed from the native stream so far —
     * monotonic, counted before the cap check, so after a
     * `PayloadTooLargeException` it includes the overrunning chunk that
     * was never delivered. Useful for progress reporting and diagnostics.
     */
    public get bytesRead(): number
    {
        return this.observedByteCount;
    }

    /**
     * The guarded stream, for WHATWG interop — piping into a transform,
     * a file sink, or a streamed response (`response.stream(...)`). This
     * is deliberately NOT the native request body: the cap and disconnect
     * semantics above apply to every consumer, with no bypass.
     */
    public get readable(): ReadableStream<Uint8Array>
    {
        return this.guardedStream;
    }

    /**
     * Primary consumption — `for await (const chunk of request.bodyStream())`.
     * Delegates to the guarded stream's own iterator, so `break` cancels
     * the stream (and the native source) exactly like a manual `cancel()`.
     */
    public [Symbol.asyncIterator](): AsyncIterableIterator<Uint8Array>
    {
        return this.guardedStream[Symbol.asyncIterator]();
    }

    private createGuardedStream(): ReadableStream<Uint8Array>
    {
        return new ReadableStream<Uint8Array>(
            {
                pull: async (controller) =>
                {
                    await this.relayNextChunk(controller);
                },
                cancel: async (reason) =>
                {
                    // Consumer-initiated stop (break / explicit cancel):
                    // propagate to the native source, never abort the
                    // broker — the client is still connected.
                    await this.discardNativeSource(reason);
                }
            },
            // highWaterMark 0: the stream never pulls ahead of the
            // consumer, so construction alone reads nothing off the wire
            // and peak memory is one in-flight chunk (the same laziness
            // contract as StreamedResponseBody's relay source).
            { highWaterMark: 0 }
        );
    }

    private async relayNextChunk(controller: ReadableStreamDefaultController<Uint8Array>): Promise<void>
    {
        if (this.nativeReader === null)
        {
            controller.close();
            return;
        }

        let readResult: BodyChunkReadResult;

        try
        {
            readResult = await this.raceReadAgainstDisconnect(this.nativeReader);
        }
        catch (error)
        {
            throw await this.normaliseSourceFailure(error);
        }

        if (readResult.done === true)
        {
            controller.close();
            return;
        }

        if (readResult.value === undefined)
        {
            // { done: false, value: undefined } violates the byte-stream
            // chunk contract. Never deliver it as data or completion — it
            // would be a runtime bug, so it fails loud as one (mirroring
            // the response engine's relayed-chunk rule) rather than being
            // classified as a disconnect.
            const chunkViolation = new TypeError("The native request body produced an undefined chunk.");

            await this.discardNativeSource(chunkViolation);
            throw chunkViolation;
        }

        const chunk = readResult.value;

        this.observedByteCount += chunk.byteLength;

        if (this.maxBytes !== null && this.observedByteCount > this.maxBytes)
        {
            const capFailure = new PayloadTooLargeException(
                `The streamed request body exceeded the ${this.maxBytes}-byte ` +
                `limit for this route after ${this.observedByteCount} bytes.`
            );

            // An errored stream never runs its cancel hook, so the native
            // source is discarded here — the remainder of the oversized
            // body is never materialised.
            await this.discardNativeSource(capFailure);
            throw capFailure;
        }

        controller.enqueue(chunk);
    }

    /**
     * Start the native read and let the composite disconnect signal win
     * the race. Bun 1.4.2 rejects a pending read when the connection dies,
     * just after firing the native signal, but the native signal's
     * reliability has varied across runtimes (oven-sh/bun#4517) — racing
     * the framework's own signal guarantees a dead connection can never
     * leave a `for await` hanging, whichever evidence source fires
     * first. The listener is per-read and removed on every outcome, and
     * the read is only started once its handlers can be attached, so no
     * rejection ever goes unobserved. On an already-aborted signal no
     * read is started at all.
     */
    private async raceReadAgainstDisconnect(reader: BodyChunkReader): Promise<BodyChunkReadResult>
    {
        const signal = this.abortBroker.signal;

        if (signal.aborted === true)
        {
            throw signal.reason;
        }

        return await new Promise((resolve, reject) =>
        {
            const relayAbort = (): void =>
            {
                reject(signal.reason);
            };

            signal.addEventListener("abort", relayAbort, { once: true });

            reader.read().then(
                (readResult) =>
                {
                    signal.removeEventListener("abort", relayAbort);
                    resolve(readResult);
                },
                (readFailure: unknown) =>
                {
                    signal.removeEventListener("abort", relayAbort);
                    reject(readFailure);
                }
            );
        });
    }

    /**
     * Fold a native read failure into the framework's semantics. A
     * rejection carrying Bun's transport-ceiling message becomes the same
     * `PayloadTooLargeException` the framework cap throws: Bun 1.4.2
     * withholds any chunk that would cross `maxRequestBodySize`, rejects
     * the read instead, and answers the client with its own terse 413.
     * Everything else is client-disconnect evidence — the inbound
     * mirror of the response engine treating stream cancellation as
     * disconnect: the broker is aborted (idempotent, first reason wins)
     * and the canonical `signal.reason` is rethrown, which the kernel's
     * quiet-abort suppression already recognises. Even a malformed chunked
     * frame surfaces here as a closed connection: on 1.4.2 Bun answers the
     * client with a 400 Bad Request itself and tears the connection down.
     */
    private async normaliseSourceFailure(error: unknown): Promise<unknown>
    {
        await this.discardNativeSource(error);

        if (this.isTransportCeilingRejection(error))
        {
            return new PayloadTooLargeException(
                "The request body exceeded the server-wide transport ceiling (Bun's maxRequestBodySize).",
                { cause: error }
            );
        }

        if (this.abortBroker.isAborted === false)
        {
            this.abortBroker.abortForClientDisconnect();
        }

        return this.abortBroker.signal.reason;
    }

    private isTransportCeilingRejection(error: unknown): boolean
    {
        // Matches Bun's own runtime message ("Request body exceeded
        // maxRequestBodySize", verified on 1.4.2) — a string Bun controls,
        // so the match is minification-safe on the framework side.
        return error instanceof Error && error.message.includes("maxRequestBodySize");
    }

    private async discardNativeSource(reason: unknown): Promise<void>
    {
        if (this.nativeReader === null)
        {
            return;
        }

        try
        {
            await this.nativeReader.cancel(reason);
        }
        catch (cancelFailure)
        {
            // Cancelling an already-errored native stream rejects with the
            // stream's stored error — routine on every mid-upload client
            // disconnect. The failure that matters has already been thrown
            // to the consumer, so this stays diagnostic-level: visible when
            // an app logs at debug, never an error-level entry per
            // disconnect.
            const requestDescription = this.abortBroker.describeRequest();

            log().channel("HTTP").debug(
                "Discarding the native request body stream itself failed — the source was already errored.",
                {
                    ...(requestDescription ?? {}),
                    error: cancelFailure instanceof Error ? cancelFailure.message : String(cancelFailure),
                }
            );
        }
    }
}
