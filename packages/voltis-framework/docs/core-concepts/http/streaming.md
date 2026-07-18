# Response streaming

`response.stream()` sends the body **while it is being produced** — the client receives the first bytes before the last ones exist. Reach for it when buffering the whole payload first is wasteful or impossible: large exports, relaying an upstream stream (an LLM API, another service), or anything generated incrementally.

```typescript
router.get('/export', (context) => {
    return context.response.stream(async (stream) => {
        for await (const row of orders.eachRow()) {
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

`{ status: ... }` sets the response status; omitted, the current status stands (`200` untouched). Headers — including cookies queued with `response.cookie(...)` — are finalised **before** the first chunk flows, so everything header-shaped must be decided by the time the handler returns.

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
- **On buffered responses it is best-effort** — only the native runtime signal feeds it. On current Bun this fires promptly on disconnect, but it carries no framework-side guarantee.

It never fires on normal completion — a request that finishes cleanly simply has a signal that never aborted. Inside a stream callback, `stream.signal` is the same instance, so producers do not need to reach back to the request.

A handler that unwinds *because* this signal fired (an upstream `fetch` rejecting with the abort) is recognised by the kernel and handled quietly — a debug-level log entry rather than a noisy error-level `500` for a client who already left.

## When a producer fails mid-stream

Once the stream starts flowing, the status line and headers are already on the wire — an HTTP fundamental, not a framework limitation — so a producer failure can never become an error response. The framework's contract for that moment:

- The failure is logged **once**, at error level on the `HTTP` channel (the exception pipeline never sees it — it is structurally off the stack).
- The stream is terminated as **detectable truncation**: the connection ends without the final chunk, so clients and proxies can tell the body is incomplete. It is never closed as if complete — a truncated payload stamped "done" would be silent corruption.
- The request signal is **not** aborted — a producer bug is a server-side failure, not a client disconnect, and firing userland disconnect cleanup for it would conflate the two.

Errors thrown while *arming* the stream — before the handler returns — still get the full negotiated `500` treatment, because nothing has been sent yet.

## Idle timeouts

Bun closes idle connections after 10 seconds by default. The framework disables that timeout for the specific requests whose response is a stream, so a quiet stream is not killed mid-flight — buffered requests keep the normal timeout. Reverse proxies impose their own read timeouts on top; see [HTTP server — Streaming and long-lived connections](../../servers/http.md#streaming-and-long-lived-connections) for the deployment picture, and [heartbeats](./server-sent-events.md#heartbeats) for how event streams stay alive through them.

## The raw escape hatch

`setBody(readable)` still accepts a `ReadableStream` and forwards it to the wire verbatim — with **none** of the lifecycle above: no lazy start, no idle-timeout handling, no disconnect propagation into `request.signal`, no default content type. It exists for the rare case where you need the transport and nothing else; prefer `stream()` everywhere the lifecycle matters.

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
- [Response](./response.md) — the buffered body helpers this page extends, and the raw `setBody()` escape hatch's home.
- [Request](./request.md) — `context.request.signal` alongside the rest of the request surface.
- [HTTP server — Streaming and long-lived connections](../../servers/http.md#streaming-and-long-lived-connections) — idle timeouts, proxy buffering, and running streams behind Nginx.
- [Caching and conditional requests](./caching.md) — `304 Not Modified` conversion, one of the discard paths that skips the producer entirely.
