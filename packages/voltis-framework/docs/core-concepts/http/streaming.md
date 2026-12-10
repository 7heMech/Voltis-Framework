# Response streaming

`response.stream()` sends the body **while it is being produced** — the client receives the first bytes before the last ones exist. Reach for it when buffering the whole payload first is wasteful or impossible: large exports, relaying an upstream stream (an LLM API, another service), or anything generated incrementally.

```typescript
// Illustrative — assumes db() from voltis/database, the Orders module's orders table and a serialiseCsvRow() of your own
router.get('/export', (context) => {
    return context.response.stream(async (stream) => {
        for await (const row of db().from(orders).stream()) {
            await stream.write(serialiseCsvRow(row));
        }
    }, { contentType: 'text/csv' });
});
```

For the event-framed flavour of streaming — pushing discrete events a browser `EventSource` consumes — see [Server-sent events](./server-sent-events.md), which builds on everything here.

## The stream writer

The callback receives a `StreamWriter` and the stream ends automatically when the callback resolves:

| Member | Returns | Notes |
| --- | --- | --- |
| `write(chunk)` | `Promise<void>` | Accepts `string` (UTF-8 encoded) or `Uint8Array`. Resolves when the client is ready for more. |
| `close()` | `void` | End the stream early, before the callback resolves. Idempotent. |
| `closed` *(getter)* | `boolean` | `true` once the stream has ended — by `close()`, completion, or disconnect. |
| `signal` *(getter)* | `AbortSignal` | The request's [client-disconnect signal](#the-client-disconnect-signal) — the same instance as `context.request.signal`. |

Writing after the stream has ended throws `StreamClosedError` — observe `signal` or check `closed` to stop cleanly instead.

## Producers are lazy, and writes are backpressured

Two guarantees shape how producers behave:

- **The callback only runs when the client actually consumes the body.** A `HEAD` request, a `304 Not Modified` conversion, or an error-path reset discards the streamed body without running a single line of your producer — so a producer with side effects (a database export, a paid upstream call) never fires for a response that goes unread.
- **`await stream.write(...)` resolves in step with consumption.** A fast producer cannot buffer unboundedly against a slow client: the write parks until the client has taken the previous chunk. Pair this with a *lazy* source (a cursor, a paginated query, an upstream stream) and memory stays flat regardless of payload size — an eager source (`await db.query('SELECT *')` into an array) is already fully in memory before the loop starts, and streaming then only bounds the output side.

## Relaying an upstream stream

`stream()` also accepts a `ReadableStream` directly — the relay form for passing an upstream body straight through:

```typescript
router.get('/mirror', async (context) => {
    const upstream = await fetch(assetUrl, { signal: context.request.signal });

    if (upstream.body === null) {
        return context.response.empty(HttpStatus.BAD_GATEWAY);
    }

    return context.response.stream(upstream.body, {
        contentType: upstream.headers.get('Content-Type') ?? undefined,
    });
});
```

The relay is lifecycle-managed like a callback stream: if the client disconnects, the framework cancels the relayed source too, so the upstream transfer stops instead of running to completion for nobody.

## Content type and status

| Situation | Resulting `Content-Type` |
| --- | --- |
| `{ contentType: '...' }` passed | Always wins, even over a previously set header |
| No option, header already set | Kept as-is |
| No option, no header | `application/octet-stream` |

`{ status: ... }` sets the response status; omitted, the current status stands (`200` untouched). Any pre-set `Content-Length` is removed when the stream is armed — the body's length is unknown at that point, so an earlier value is stale by definition, and the transport stamps the true framing itself. In the rare case the total length *is* genuinely known, set the header after arming — later in the handler, or from [after-middleware](#middleware-and-streamed-responses) (last write wins). That informs the response's header read-model for downstream middleware and logging; the wire framing remains the transport's decision, and a paced stream is sent chunked regardless. Headers — including cookies queued with `response.cookie(...)` — are finalised **before** the first chunk flows, so everything header-shaped must be decided by the time the handler returns.

## The client-disconnect signal

`context.request.signal` is an `AbortSignal` that fires when the client is gone. Pass it anywhere an `AbortSignal` is accepted so abandoned requests stop their upstream work — the difference between a closed tab costing you nothing and it running a paid call to completion:

```typescript
router.get('/search', async (context) => {
    const upstream = await fetch(searchUrl, { signal: context.request.signal });

    return context.response.json(await upstream.json());
});
```

The framework owns this signal and aggregates every disconnect source behind it, which gives it two fidelity tiers:

- **On streamed responses it is first-class.** Consumer cancellation (the runtime's guaranteed disconnect path) and failed SSE heartbeat writes both fire it, in addition to the runtime's native signal.
- **On buffered responses it is best-effort** — only the native runtime signal feeds it. On Bun 1.4.5 this fires promptly on disconnect, but it carries no framework-side guarantee.

It never fires on normal completion — a request that finishes cleanly simply has a signal that never aborted. Inside a stream callback, `stream.signal` is the same instance, so producers do not need to reach back to the request.

A handler that unwinds *because* this signal fired (an upstream `fetch` rejecting with the abort) is recognised by the kernel and handled quietly — a debug-level log entry rather than a noisy error-level `500` for a client who already left. A request that is already known-dead when dispatch begins is short-circuited entirely: answered with an empty response before routing, middleware, or the handler run. Best-effort, not a guarantee — a disconnect can always race dispatch.

## When a producer fails mid-stream

Once the stream starts flowing, the status line and headers are already on the wire — an HTTP fundamental, not a framework limitation — so a producer failure can never become an error response. The framework's contract for that moment:

- The failure is logged **once**, at error level on the `HTTP` channel (the exception pipeline never sees it — it is structurally off the stack).
- The stream is terminated as an **error, never a clean close**: the framework never stamps a cut-off body as complete — a truncated payload marked "done" would be silent corruption. The client sees the transfer fail (the connection is reset), so it can detect the truncation on its own rather than mistake a partial body for a whole one.
- The request signal is **not** aborted — a producer bug is a server-side failure, not a client disconnect, and firing userland disconnect cleanup for it would conflate the two.

Errors thrown while *arming* the stream — before the handler returns — still get the full negotiated `500` treatment, because nothing has been sent yet.

## Middleware and streamed responses

A streamed response moves through the [middleware](../middleware.md) stack as a normal `HttpResponse` — the body just happens to be produced later, while the client consumes it, after the stack has fully unwound. That timing splits middleware work into three tiers:

- **Headers, status, and cookies compose fully.** After-middleware runs before anything is on the wire — headers (queued cookies included) are finalised after the stack unwinds, so `setHeader(...)`, `cookie(...)`, and status changes land on a streamed response exactly as on a buffered one.
- **Replacing the body is clean.** A body helper (`json()`, `html()`, `setBody(...)`) called on a response holding a pending stream discards that stream — and because producers are [lazy](#producers-are-lazy-and-writes-are-backpressured), the discarded producer never ran, so there are no half-executed side effects.
- **Buffering the body is impossible — everywhere, not just in Voltis.** Middleware that needs the *complete* body (an ETag from a content hash, a full-document rewrite) cannot have it: at middleware time the body does not exist yet. That is the nature of streaming, shared by every framework; the job belongs in the handler, or in a stream transform. (For ETags specifically no hash is needed — see [Caching — streamed responses](./caching.md#streamed-responses).)

Middleware that must branch on the body's nature can check `response.hasStreamingBody`.

The advanced pattern is a **stream transform** — reshaping chunks as they flow, buffering nothing. Piping the streamed body through a `TransformStream` locks the original (so replacing the body does *not* discard it) and carries backpressure straight through:

```typescript
// After-middleware: reshape chunks in flight — nothing is buffered.
const body = context.response.body;

if (body instanceof ReadableStream) {
    context.response.setBody(body.pipeThrough(new TransformStream({ transform: reshapeChunk })));
}
```

One trade to know about: piping **primes the chain** — the producer starts and yields its first chunk at pipe time, so the [lazy-producer guarantee](#producers-are-lazy-and-writes-are-backpressured) does not survive a transform (a `HEAD` or discarded response would run the producer's first iteration). If the producer has per-request side effects, gate the transform — skip it for `HEAD`, or apply the transform in the handler instead. Do not try to recover laziness with a `{ highWaterMark: 0 }` writable strategy: a zero-high-water-mark `TransformStream` stalls `pipeThrough`'s pump entirely.

One measurement caveat: `RequestLoggingMiddleware` durations (and any timing middleware) measure **time to headers**, not the stream's lifetime — the middleware stack has long unwound by the time the last chunk flows.

## Streamed responses and the request scope

A streaming producer is a full citizen of its request's [request scope](../facades-and-helpers.md#the-request-scope). The frame active when the stream is armed — inside the handler — is captured and re-entered around the producer's start, and the kernel keeps the request's per-request store live until the stream settles. Request-scoped facades and request-scoped services therefore resolve the **same per-request instances** inside the producer as in the handler or middleware, for the stream's whole life:

```typescript
// Illustrative — Visit is a request-scoped facade (create:facade --request-scoped).
router.get('/live-dashboard', (context) => {
    return context.response.eventStream(async (stream) => {
        // The same per-request instance the handler and middleware saw —
        // the producer runs inside the request's own scope.
        const visit = await Visit.current();

        for await (const metric of metricsFeed(stream.signal)) {
            await stream.send({ metric: metric, visitor: visit.visitorId });
        }
    });
});
```

The scope settles **with the stream** — whichever comes first:

- the producer completes (the stream auto-closes),
- the producer calls `stream.close()` explicitly,
- the client disconnects (consumer cancellation or a failed [heartbeat](./server-sent-events.md#heartbeats)),
- the producer [fails mid-stream](#when-a-producer-fails-mid-stream),
- the stream's session ends, for a signed-in user's stream: a sign-out, a revocation, or anything else that would stop the session letting a request through ([Streams and signed-in users](../../auth/streams.md)), or
- the server [drains for shutdown](#what-happens-on-server-shutdown).

Each of these ends the request's scope as `completed` or as `failed` with a reason, the outcome its disposal listeners receive ([Request lifecycle — How a scope ends](../../architecture/request-lifecycle.md#how-a-scope-ends--scopeoutcome)). At that point the request is over: its store is disposed, and a request-scoped read from work that outlives the stream fails loud with `RequestScopeEndedError` — including reads after your own `close()` call, so do scoped work *before* closing. Observing "the client is gone" stays the job of [`stream.signal`](#the-client-disconnect-signal); normal completion just ends the scope quietly.

The database module's leak net runs at the same moment: a query-builder [`stream()`](../../database/query-builder/streaming.md) the producer opened and left open is closed then, with a warning, and its connection returned to the pool. The request's unit of work ends then too: a row or an entity the request loaded is usable inside the producer, as in the handler, and refused once the stream has settled ([Where state lives](../../database/orm/where-state-lives.md)), and the warnings the unit of work logs at a request's end are written at that moment when the scope ends as `completed` — the producer finished or called `close()` — and not at all when it ends as `failed`: a producer failure, a client disconnect or a shutdown ([The unit of work](../../database/orm/unit-of-work.md)).

A request whose armed stream never reaches the wire — a `HEAD` request, an error thrown after arming — settles immediately when the handler returns, exactly like a buffered response: the producer never ran, so there is nothing to wait for.

### The session is not part of the stream

The request scope lives as long as the stream; the [session](../../session/index.md) does not. A session is saved, and its cookie sent, as the response is finalised, which is before the producer starts, so every member of `context.session` throws `SessionClosedError` inside the producer. Read what the stream needs from the session in the handler, and close over the values:

```typescript
// Illustrative — on a route with a session
router.get('/notifications', (context) => {
    const userId = context.session.userId;   // read while the session is open

    return context.response.eventStream(async (stream) => {
        for await (const notification of notificationsFor(userId, stream.signal)) {
            await stream.send(notification);
        }
    });
});
```

A streamed response that read the session is still marked private as it is finalised, with `Vary: Cookie` ([Using the session](../../session/using-the-session.md#the-session-closes-as-the-response-is-finalised)). A change to the session, such as signing someone out, is made in the handler before the stream is returned: in the producer it throws `SessionClosedError` ([Streams and signed-in users — Changing the session from a stream](../../auth/streams.md#changing-the-session-from-a-stream)).

### A stream ended because its session ended

A stream on a route in the web group belongs to its session, and is held to what a request is held to. When its user signs out, is signed out everywhere, is deleted, or has the session revoked, the stream is ended at once in the same server process, and at the next recheck of open streams for what another process did:

- **an event stream is closed cleanly,** after a `: session ended` comment line;
- **any other streamed response is cut off,** so its client sees the transfer fail;
- **the request's signal aborts,** as for a client disconnect or a shutdown;
- **the request's scope ends as `failed`,** with the reason `session-ended`.

[Streams and signed-in users](../../auth/streams.md) covers the recheck and its setting, `auth.streams.recheckInterval`.

## Idle timeouts

The server closes a connection that has carried no data for about 35 seconds (the runtime counts in four-second steps, so between 33 and 36). The framework disables that timeout for the specific requests whose response is a stream, so a quiet stream is not killed mid-flight — buffered requests keep the normal timeout, so a handler that takes longer than that to start its answer has its connection closed with no answer. Reverse proxies impose their own read timeouts on top; see [HTTP server — Streaming and long-lived connections](../../servers/http.md#streaming-and-long-lived-connections) for the deployment picture, and [heartbeats](./server-sent-events.md#heartbeats) for how event streams stay alive through them.

## What happens on server shutdown

In-flight streams participate in the [graceful shutdown](../../system/shutdown.md#draining-http-requests) drain:

- **Finite streams** — downloads, exports, relays — get the shared drain window (`app.shutdown.httpDrainTimeoutMs`, default 10 seconds) to finish naturally, alongside every other in-flight request.
- **At the deadline**, an unfinished stream's request signal aborts with the framework's server-shutdown reason — the same signal as a client disconnect, so a producer wired to [`request.signal`](#the-client-disconnect-signal) stops its upstream work for free — and the stream is errored server-side rather than closed as complete, exactly as for a [mid-stream producer failure](#when-a-producer-fails-mid-stream), so the client sees the transfer fail.
- **Event streams are not given the window** — they are ended proactively and cleanly the moment the drain begins, because they would otherwise never end. See [Server-sent events — server shutdown](./server-sent-events.md#what-happens-on-server-shutdown).
- **A stream armed mid-drain** (a handler that was already running when shutdown began) is ended before it reaches the wire.

## The raw escape hatch

`setBody(readable)` accepts a `ReadableStream` and arms it with the **same transport lifecycle** as `stream()`'s relay form — lazy start, idle-timeout handling, disconnect propagation into `request.signal`, upstream cancellation on disconnect or discard, and mid-stream failure containment — but touches **no headers at all**: no default content type, no status change. It is the header-silent form, for when every header is already exactly as you want it (the [middleware stream-transform pattern](#middleware-and-streamed-responses) is the canonical case). Prefer `stream()` / `eventStream()` everywhere else — they manage the header side too. Chunks must be `Uint8Array` or `string`, as with the relay form.

## Errors

All streaming errors extend the `HttpStreamingError` base (itself extending `Error` — these are mechanism failures, not HTTP responses), so one handler registration catches the family:

| Error | Thrown when |
| --- | --- |
| `StreamClosedError` | `write()` after the stream ended |
| `EventStreamClosedError` | `send()` / `comment()` after an event stream ended |
| `InvalidServerSentEventError` | An event field or payload the wire format cannot carry |
| `InvalidHeartbeatIntervalError` | A malformed heartbeat interval (config or per-route option) |

---

## Related

- [Server-sent events](./server-sent-events.md) — the event-framed layer on top of streaming: `eventStream()`, ids and reconnection, heartbeats, and the proxy-safe defaults.
- [Request body streaming](./request-body-streaming.md) — the inbound sibling: `request.bodyStream()`, the one-shot consumption contract, per-chunk size caps, and the echo composition with `stream()`.
- [Middleware](../middleware.md) — the stack streamed responses move through; see [Middleware and streamed responses](#middleware-and-streamed-responses) for what composes.
- [Facades & Helpers — request-scoped facades](../facades-and-helpers.md#request-scoped-facades) — the facade family producers can keep using mid-stream; see [Streamed responses and the request scope](#streamed-responses-and-the-request-scope).
- [Response](./response.md) — the buffered body helpers this page extends, and the raw `setBody()` escape hatch's home.
- [Request](./request.md) — `context.request.signal` alongside the rest of the request surface.
- [HTTP server — Streaming and long-lived connections](../../servers/http.md#streaming-and-long-lived-connections) — idle timeouts, proxy buffering, and running streams behind Nginx.
- [Graceful shutdown](../../system/shutdown.md#draining-http-requests) — the drain window streams get on shutdown, and what termination at the deadline looks like.
- [Caching and conditional requests](./caching.md) — `304 Not Modified` conversion, one of the discard paths that skips the producer entirely.
- [Using the session](../../session/using-the-session.md#the-session-closes-as-the-response-is-finalised) — why a producer reads nothing from the session, and what to read before it starts.
- [Streams and signed-in users](../../auth/streams.md) — a stream that ends with its session, and the recheck that finds what another process did.
