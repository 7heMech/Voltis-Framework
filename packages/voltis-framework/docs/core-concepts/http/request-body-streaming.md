# Request body streaming

`request.bodyStream()` reads the incoming body **chunk by chunk as it arrives off the wire**, instead of buffering it into memory first. Reach for it when the payload is large or when you want to process bytes incrementally: accepting uploads, hashing or forwarding a body as it arrives, or relaying a request body into another stream. It is the inbound sibling of [`response.stream()`](./streaming.md) — same opt-in philosophy, same disconnect machinery, pointed at the other direction.

```typescript
router.post('/upload', async (context) => {
    let receivedBytes = 0;

    for await (const chunk of context.request.bodyStream()) {
        receivedBytes += chunk.byteLength;   // hash it, spool it, forward it…
    }

    return context.response.json({ receivedBytes });
}).maxBodySize(ByteSize.mebibytes(64));
```

Streaming is **opt-in per request**. A handler that never calls `bodyStream()` gets exactly the buffered behaviour documented in [Request](./request.md) — nothing about the ordinary path changes.

## The body stream

`bodyStream()` returns a `RequestBodyStream` — a small reader with three members:

| Member | Returns | Notes |
| --- | --- | --- |
| `for await (const chunk of stream)` | `Uint8Array` per iteration | The primary way to consume: chunks in arrival order, raw bytes. `break` stops cleanly and discards the rest. |
| `readable` *(getter)* | `ReadableStream<Uint8Array>` | The same stream as a WHATWG object, for `pipeThrough(...)` / `pipeTo(...)` composition. |
| `bytesRead` *(getter)* | `number` | Running total of bytes observed so far — progress reporting and diagnostics. |

Three behaviours worth knowing:

- **Nothing is read until you read.** Opening the stream costs nothing — the first byte is pulled off the wire when your loop asks for it, and the framework never buffers ahead of you. Peak memory is one in-flight chunk, whatever the body's total size.
- **One consumer.** The iterator and `readable` are the same underlying stream; consuming through both at once throws the standard WHATWG `TypeError: ReadableStream is locked`. Pick one.
- **Chunks are raw bytes.** No decoding, no parsing, no [input transforms](./input-transforms.md) — see [decoding text](#decoding-text-as-it-arrives) for the UTF-8 recipe.

## One body, one consumption mode

An HTTP request body arrives over the socket **exactly once** — it is a one-way tape, not a file you can reopen. So every request is consumed in exactly one mode:

- **Buffered** — the default. The framework drains the body into memory once, memoises it, and every helper (`json()`, `text()`, `request.body.*`, `validate(...)`) reads from that copy. That is why repeated buffered reads are always safe.
- **Streamed** — `bodyStream()`. The bytes flow to your consumer as they arrive, and the framework **keeps nothing**.

The first consuming call picks the mode. Crossing modes afterwards fails loudly — **the second call throws**, and the error names the state the body is already in (the same shape as the web platform's `TypeError: Body already used`):

| You called first | Then you call | The second call throws |
| --- | --- | --- |
| any buffered read — `text()` / `json()` / `xml()` / `bytes()` / `arrayBuffer()` / `formData()` / the `request.body.*` views / `validate(...)` | `bodyStream()` | `RequestBodyAlreadyBufferedError` — the body is already buffered; there is nothing left on the wire to stream |
| `bodyStream()` | any buffered read above | `RequestBodyAlreadyStreamedError` — the body is streaming to your consumer; the framework holds no copy to parse |
| `bodyStream()` | `bodyStream()` again | `RequestBodyAlreadyStreamedError` — the stream was already handed out |

Why can't both work? Because honouring a buffered read after streaming would require the framework to have **secretly kept a whole-body copy** of everything that flowed past — which is buffering, the exact memory cost `bodyStream()` exists to opt out of. The reverse direction is the same lie mirrored: a "stream" served from an already-buffered body would report success while the memory was already spent. Every streaming-capable framework has this boundary; Voltis makes crossing it a typed, loud error instead of the silent empty read some ecosystems give you.

Two edges of the contract:

- **A bodiless request (`GET`, `HEAD`) can open the stream** — it completes immediately with zero chunks. The mode still flips: the contract is the consumption *mode*, not the bytes, so behaviour stays predictable whether or not a body happens to be present.
- **`validate()` after streaming throws rather than "passing".** The genuinely dangerous alternative would be validation quietly running against an empty snapshot while the real payload streamed past it — a green check for the wrong reason. The loud error is the contract protecting you.

## Streamed bodies skip the input pipeline

The buffered path runs every body through the input pipeline — [input transforms](./input-transforms.md), the deep-frozen [`request.body.*` read-model](./immutable-input.md), and [`request.validate(...)`](../../validation/form-requests.md). Those are all **whole-body** operations: they need the complete value, and a stream has no complete value until it ends. Waiting for the end would mean buffering — so streamed bodies skip the pipeline entirely, by design. The chunks you receive are exactly the bytes the client sent.

Everything that is **not** the body's content still applies in full: query and route-parameter accessors and validation, header reads, content negotiation, cookies, middleware — and the [size limits below](#request-size-limits-when-streaming). You are opting the body's *content* out of the pipeline, nothing else.

**A streamed-body route in the web group gets its CSRF token in the `X-CSRF-Token` header.** The CSRF check reads a form's `_token` field only by reading the whole body, so a client that streams its body to such a route sends the token in the header, as the [browser client](../../frontend/client.md) does ([CSRF protection](../../session/csrf.md#a-route-that-reads-its-body-as-a-stream)).

Validating streamed content is the consumer's job, in one of two shapes:

- **Validate as you go** — enforce invariants per chunk or per parsed unit as bytes arrive (a running hash to verify against a declared checksum, a format check per record).
- **Validate at the end, before acting** — accumulate what you need (to disk, to a temp location, to a summary), and reject before any side effect if the completed whole fails your rules.

## Request size limits when streaming

**The framework's per-route body cap is the size enforcement for a streamed body** — the same effective limit the buffered path uses (the route's `.maxBodySize(...)` override, or the global `http.maxBodySize`), enforced **per chunk as bytes arrive**:

- Every chunk is counted against the effective limit. The chunk that pushes the tally over is **never delivered**: the stream is cancelled and `PayloadTooLargeException` (`413`) is thrown from the read your handler is awaiting.
- Let it propagate and the client receives the standard negotiated `413` — same envelope, same `code: "payload_too_large"` as the buffered path (see [Request size limits — the 413 response](./request-size-limits.md#the-413-response)).
- **Memory is bounded by the limit plus one chunk**, however large the sender claims or lies. An oversized chunked upload against an 8 KiB route stops within a chunk of 8 KiB — it never buffers to the server-wide ceiling.
- The `Content-Length` pre-check still runs before your handler: a body that *honestly declares* more than the effective limit is rejected `413` before dispatch, so your producer never starts for it.
- An **unread** stream buffers nothing — consumption is what pulls bytes, so a handler that opens `bodyStream()` and never reads cannot be memory-flooded, and a stalled sender is bounded by the [idle timeout](#idle-timeouts).

Do **not** lean on Bun's transport ceiling (`maxRequestBodySize`) as a per-route limit for streams. It is a coarse, server-wide backstop, set 4 MiB above `max(global, largest route override)`, and the framework's per-chunk enforcement above is the limit that answers. Bun does enforce the ceiling on streamed reads, and it takes bytes off the socket ahead of a slow handler, but the margin is wider than that lead (verified on Bun 1.4.5), so the per-chunk check sees the crossing chunk first even when your handler reads slowly. Should the ceiling ever cut a read off, the read your handler is awaiting still throws `PayloadTooLargeException`, while Bun answers the client with its own terse `413`.

One wire-level nuance: the `413` is sent **early**, while the client may still be uploading. Well-behaved clients stop sending and tear the connection down when a final response arrives mid-request — the connection cannot be reused with a half-sent body on it.

### Adjusting the cap per route

Streamed routes use the [existing cap surface](./request-size-limits.md) unchanged — there is no separate streaming setting:

```typescript
// A generous streamed upload endpoint:
router.post('/videos', VideoController.receive)
    .maxBodySize(ByteSize.gibibytes(2));
```

- `.maxBodySize(...)` on the route (or `maxBodySize` on a [route group](./request-size-limits.md#how-a-limit-is-chosen-for-a-request), closest-wins) adjusts the effective limit; the global `http.maxBodySize` covers routes that declare nothing.
- Raising a route's cap **automatically raises the transport ceiling** at boot, so a generous streaming route works end to end with that one declaration — no config edits.
- **There is no "unlimited" option, by design.** Every route always has a finite effective cap (`http.maxBodySize` is required config). For an effectively-uncapped streaming route, declare an explicit large cap — `ByteSize.gibibytes(100)` — which is bounded-by-declaration: the route states its tolerance rather than receiving silent infinity.

## Client disconnects

If the client vanishes mid-upload, two things happen together:

- **`request.signal` aborts** with the client-disconnect reason — any upstream work holding the signal (a `fetch`, a driver call) is cancelled, exactly as on the response side.
- **The pending read rejects with that same reason** (the identical `signal.reason` instance), so a `for await` loop ends at the point of disconnect instead of hanging. This holds even when the runtime never fails the read itself — the framework races every read against its own disconnect signal, so a dead connection can never leave a consumer waiting forever.

A handler that simply lets that rejection unwind is handled **quietly** by the kernel: a debug-level log entry, no error-level noise for a client who already left — the same [quiet-abort treatment](./streaming.md#the-client-disconnect-signal) streamed responses get. Catch it only when you have cleanup of your own to run (remove a partial temp file, say), and rethrow:

```typescript
router.post('/import', async (context) => {
    const spool = createTemporarySpool();

    try {
        for await (const chunk of context.request.bodyStream()) {
            await spool.append(chunk);
        }
    } catch (error) {
        await spool.discard();   // partial upload — never act on it
        throw error;             // let the kernel classify and respond
    }

    return context.response.json({ stored: await spool.commit() });
});
```

The rejection you observe is an `AbortError` `DOMException` whose message names the client disconnect — never invent your own classification; compare against `context.request.signal.reason` or just rethrow.

The same mechanics carry [graceful shutdown](../../system/shutdown.md#draining-http-requests): an in-progress upload gets the drain window to finish, and one that outlives it has `request.signal` aborted with the server-shutdown reason — the pending read rejects identically, the cleanup-and-rethrow pattern above runs unchanged, and the kernel answers the still-connected client `503` with `Retry-After: 1` rather than treating the unwind as an application failure.

## Decoding text as it arrives

Chunks are raw bytes, and chunk boundaries are **byte** boundaries — a multi-byte character can arrive split across two chunks. Decode with a single stateful `TextDecoder`, in **fatal** mode so malformed input fails loudly instead of being silently repaired with replacement characters (the same strictness the buffered `text()` accessor applies):

```typescript
router.post('/logs', async (context) => {
    // One decoder for the whole body: `fatal` rejects malformed UTF-8, and
    // `{ stream: true }` carries characters that span chunk boundaries.
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let lineCount = 0;

    for await (const chunk of context.request.bodyStream()) {
        lineCount += countLines(decoder.decode(chunk, { stream: true }));
    }

    decoder.decode();   // flush — throws if the body ended mid-character

    return context.response.json({ lineCount });
});
```

Never decode chunks with independent `decode()` calls — without `{ stream: true }` a character split across chunks is malformed input to both halves. (The platform's `TextDecoderStream('utf-8', { fatal: true })` behaves identically at runtime and pipes from `readable`, but Bun's current type definitions do not yet accept its constructor arguments — the explicit decoder above is the pattern that compiles cleanly today.)

## Piping and composition

`readable` makes the stream a first-class WHATWG citizen. The standout composition is the **echo / relay shape** — streaming the request body straight into a [streamed response](./streaming.md) while both are in flight:

```typescript
// Full duplex: bytes are echoed back while the upload is still arriving.
router.post('/echo', (context) => {
    return context.response.stream(context.request.bodyStream().readable, {
        contentType: 'application/octet-stream',
    });
});
```

The lifecycle stays managed end to end: a client disconnect cancels the response, which cancels the relay, which cancels the request stream — and the size cap still applies to the inbound side. (One caveat inherited from response streaming: once response headers are committed, a mid-relay cap breach surfaces as truncation, not a `413` — the status is already on the wire.)

Ordinary `pipeThrough(...)` transforms (decompression, framing, the [text decoder above](#decoding-text-as-it-arrives)) and `pipeTo(...)` sinks compose the same way, with backpressure carried through: a slow consumer slows the wire read, never a buffer.

## Idle timeouts

The server closes a connection that has carried no data for about 35 seconds, and — unlike [streamed responses](./streaming.md#idle-timeouts), where the framework disables it — the timeout stays **on** for requests consuming a streamed body. That is deliberate: the timer resets on every byte received, so a slow-but-live upload is safe, while a sender that goes completely silent mid-body is closed rather than holding the connection open indefinitely. The kill surfaces to your handler as an ordinary [disconnect](#client-disconnects). See [HTTP server — Streaming and long-lived connections](../../servers/http.md#streaming-and-long-lived-connections) for the deployment picture (proxy read timeouts add their own, stricter bounds).

## Errors

The consumption-mode errors join the [streaming error family](./streaming.md#errors) — they extend `HttpStreamingError` (itself extending `Error`; these are programmer errors, not HTTP responses), so one handler registration catches them all:

| Error | Thrown when |
| --- | --- |
| `RequestBodyAlreadyBufferedError` | `bodyStream()` after any buffered read — the body is already in memory |
| `RequestBodyAlreadyStreamedError` | Any buffered read (or a second `bodyStream()`) after streaming began |

An oversized streamed body throws the existing `PayloadTooLargeException` (`413`) — the [same exception both buffered cap layers throw](./request-size-limits.md#the-413-response), so a handler registered for it covers every path. A client disconnect rejects the read with the `request.signal` reason rather than a dedicated error class.

---

## Related

- [Request](./request.md) — the buffered body accessors this page is the alternative to, and the rest of the request surface.
- [Request size limits](./request-size-limits.md) — the cap machinery streamed reads enforce per chunk: `http.maxBodySize`, `.maxBodySize(...)`, and the `413` contract.
- [Response streaming](./streaming.md) — the outbound sibling: `response.stream()`, the shared disconnect signal, and the echo composition's other half.
- [Input transforms](./input-transforms.md) — the buffered-path normalisation streamed bodies deliberately skip.
- [HTTP server — Streaming and long-lived connections](../../servers/http.md#streaming-and-long-lived-connections) — idle timeouts and reverse-proxy limits around long-lived requests.
- [Graceful shutdown](../../system/shutdown.md#draining-http-requests) — the drain window uploads get on shutdown, and the `503` a drain-terminated upload is answered with.
- [Exception handling](../exception-handling.md) — mapping `PayloadTooLargeException` or the `HttpStreamingError` family to custom handlers.
