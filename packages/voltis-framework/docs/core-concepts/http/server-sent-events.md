# Server-sent events (SSE)

Server-sent events push a one-way stream of events from the server to the browser over plain HTTP — the transport behind live dashboards, notification feeds, and LLM token streaming. The browser side is the built-in [`EventSource`](https://developer.mozilla.org/en-US/docs/Web/API/EventSource), which reconnects automatically when the connection drops. When the client never needs to *send* on the same channel (it can always make ordinary requests), SSE does everything WebSockets would — with none of the connection-upgrade machinery.

`response.eventStream()` is the server side:

```typescript
router.get('/ticker', (context) => {
    return context.response.eventStream(async (stream) => {
        await stream.send('connected');
        await stream.send({ price: 101.4 }, { event: 'tick', id: '1' });
        await stream.send({ price: 101.9 }, { event: 'tick', id: '2' });
        stream.close();
    });
});
```

```javascript
// Browser
const source = new EventSource('/ticker');
source.addEventListener('tick', (event) => {
    console.log(JSON.parse(event.data));
});
```

The stream ends when the callback resolves; `close()` ends it early. This page covers the event layer — the underlying stream mechanics (laziness, backpressure, mid-stream failures, the disconnect signal) are shared with [Response streaming](./streaming.md).

## Sending events

`send()` accepts a data payload plus optional fields, or a prebuilt `ServerSentEvent`:

```typescript
import { ServerSentEvent } from 'voltis/http';

await stream.send('plain text');                                  // bare data frame
await stream.send({ user: 7 }, { event: 'joined', id: '42' });    // JSON payload + type + id
await stream.send(ServerSentEvent.create('bye', { retry: 5000 }));// reusable value object
await stream.comment('checkpoint');                                // ": checkpoint" — ignored by clients
```

| Option | Meaning |
| --- | --- |
| `event` | The event type — dispatched to `addEventListener(event, ...)` client-side instead of the default `message` listener. |
| `id` | The event id the browser remembers and echoes back on reconnect (see below). |
| `retry` | Reconnection-delay hint in whole milliseconds — sets the client's retry interval. |

**Payload rule:** a `string` is carried verbatim (line breaks become multiple `data:` lines and reassemble losslessly client-side); any other value is serialised with `JSON.stringify`. Values JSON cannot represent — `undefined`, functions, symbols, `BigInt`, circular structures — are rejected **at the call site** with `InvalidServerSentEventError`, never deferred: by the time an event sends, the response headers are committed, so a deferred serialisation failure would corrupt a live stream. The same fail-loud validation applies to `id` / `event` (no line breaks; no NUL in `id`) and `retry` (a non-negative **safe** integer — beyond `Number.MAX_SAFE_INTEGER` integer precision is lost, and values that large would stringify to exponential notation, which the client's parser silently ignores).

On the wire, each `send()` is one complete, self-delimiting frame:

```
event: tick
id: 2
data: {"price":101.9}

```

Sending after the stream has ended throws `EventStreamClosedError` — the canonical loop below never hits it, because the disconnect signal ends the loop first.

## Event ids and reconnection

Stamp events with `id` and reconnection becomes resumable. The browser remembers the last id it received, and when `EventSource` reconnects it sends that id back as the `Last-Event-ID` request header — read it with `request.lastEventId()`:

```typescript
router.get('/feed', (context) => {
    const lastSeenId = context.request.lastEventId();   // null on a fresh connect

    return context.response.eventStream(async (stream) => {
        for (const entry of feed.entriesAfter(lastSeenId)) {
            await stream.send(entry.payload, { id: entry.id });
        }
    });
});
```

A fresh connect replays from the start; a reconnect resumes from the next unseen event. The `retry` option tunes how quickly the browser attempts the reconnect.

## Heartbeats

Event streams are often quiet for long stretches, and quiet connections die in the wild: reverse proxies enforce read timeouts (Nginx defaults to 60 seconds), and a silently dead connection is otherwise undetectable until the next write. The framework therefore writes a comment frame (`: heartbeat`) on an interval, which does double duty — it keeps proxy timeouts from firing, **and** a heartbeat write that fails is treated as the connection being lost, aborting `request.signal` so your producer stops.

The interval is configurable app-wide in `config/http.ts` and per-route:

```typescript
// config/http.ts (excerpt)
streaming: {
    heartbeatIntervalMs: env<number>('HTTP_SSE_HEARTBEAT_MS', 15000),
},
```

```typescript
return context.response.eventStream(callback, { heartbeatIntervalMs: 5000 });  // per-route override
return context.response.eventStream(callback, { heartbeatIntervalMs: 0 });     // disabled for this stream
```

The default of 15 000 ms sits safely below Nginx's 60-second default read timeout. Keep it below whatever *your* proxy enforces. A present-but-malformed value (negative, fractional, `NaN`) fails loud with `InvalidHeartbeatIntervalError` — at boot for the config key, at call time for the option.

## Proxy-safe by default

`eventStream()` stamps the headers a live event stream needs, at call time (a later `setHeader()` on the handler or after-middleware still wins):

| Header | Why |
| --- | --- |
| `Content-Type: text/event-stream; charset=utf-8` | The SSE media type `EventSource` requires. |
| `Cache-Control: private, no-cache, no-transform` | A live stream is for one client and is never cached; `no-transform` stops intermediaries compressing or rewriting it, which would break the framing. |
| `X-Accel-Buffering: no` | Disables Nginx's per-response buffering — events flow immediately without touching `nginx.conf`. |

Any stale `Content-Length` is removed, and the framework never sets hop-by-hop headers (`Connection`, `Keep-Alive`, `Transfer-Encoding`) — the transport owns framing. For proxy read timeouts and the rest of the deployment picture, see [HTTP server — Streaming and long-lived connections](../../servers/http.md#streaming-and-long-lived-connections).

The [session](../../session/index.md) is saved before the stream starts, so the producer cannot use it: read what the stream needs from `context.session` in the handler ([Response streaming](./streaming.md#the-session-is-not-part-of-the-stream)).

## Streaming LLM responses

The shape that motivated the feature — relay upstream tokens as events, and pass `stream.signal` upstream so a closed tab cancels the paid call immediately:

```typescript
router.post('/chat', async (context) => {
    const prompt = context.request.body.get('prompt');

    return context.response.eventStream(async (stream) => {
        // stream.signal IS context.request.signal — it aborts on disconnect,
        // so the upstream call stops billing the moment the client leaves.
        const completion = await llmClient.streamCompletion(prompt, { signal: stream.signal });

        try {
            for await (const token of completion) {
                await stream.send({ token }, { event: 'token' });
            }

            await stream.send('[DONE]', { event: 'done' });
        } catch (error) {
            if (stream.signal.aborted) {
                return;             // client left; upstream already cancelled — a normal end
            }

            throw error;            // real upstream failure — logged once, stream truncated
        }
    });
});
```

`stream.closed` and the typed errors cover the edges; the disconnect semantics, mid-stream failure contract, and idle-timeout handling are exactly those of [Response streaming](./streaming.md).

### Telling the client about a failure

An uncaught throw truncates the stream — the client sees a dropped connection, and a browser `EventSource` quietly auto-reconnects. When the client should instead be *told* the stream failed, send a terminal event of your own from the `catch` before returning. SSE has no standard error frame, so the event name and payload are your application's wire contract:

```typescript
} catch (error) {
    if (stream.signal.aborted) {
        return;
    }

    // App-level contract: name it anything except `error` — EventSource fires
    // its own built-in `error` event on connection trouble, so a server event
    // of the same name is ambiguous at the client's listener.
    await stream.send({ message: 'The stream failed — please retry.' }, { event: 'stream-error' });
    stream.close();
}
```

Two things to keep in mind:

- Any stream end — clean or not — looks like a dropped connection to `EventSource`, which reconnects and re-runs the route. The contract needs both halves: the client calls `source.close()` when it receives the terminal event (`done` or `stream-error`).
- Catching the error means the framework never logs it — the single-log mid-stream containment only fires for *uncaught* throws. Report it yourself via the logger if it should be visible.

## What happens on server shutdown

An event stream never ends on its own — that is its design — so during a [graceful shutdown](../../system/shutdown.md#draining-http-requests) the framework does not wait for open streams. The moment the HTTP drain begins, every open event stream is ended proactively:

1. The producer's `request.signal` aborts with the server-shutdown reason, stopping its upstream work (a subscription, an LLM relay) exactly as a client disconnect would.
2. A best-effort final comment frame — `: server shutting down` — is written to connected clients.
3. The stream closes **cleanly**. A clean close is a complete SSE response, not an error.

Clients need no special handling: `EventSource` treats any stream end as a dropped connection and [reconnects automatically](#event-ids-and-reconnection) — after a rolling deploy, the reconnect lands on the replacement process, with `Last-Event-Id` carrying resume state if you [send ids](#event-ids-and-reconnection). The comment frame is invisible to `onmessage` handlers by design; it exists so proxies and raw-protocol consumers see an orderly end rather than a silent drop.

## When the user's session ends

An event stream of a signed-in user is ended when its session ends: the user signs out, is signed out everywhere, is deleted, or has the session revoked. The producer's `request.signal` aborts, a `: session ended` comment line is written, and the stream closes cleanly. `EventSource` reconnects by itself, and its new request, with no signed-in user behind it, is answered with a `401` on a route in the auth group, which stops it reconnecting ([Streams and signed-in users](../../auth/streams.md)).

An event stream makes no request while it is open, so it does not keep its session alive: a user whose only activity is an open stream is signed out when the session's idle timeout passes.

## Errors

| Error | Thrown when |
| --- | --- |
| `EventStreamClosedError` | `send()` / `comment()` after the stream ended (close, completion, or disconnect) |
| `InvalidServerSentEventError` | A payload or field the wire format cannot carry — non-serialisable data, line breaks in `id` / `event`, NUL in `id`, a malformed `retry` |
| `InvalidHeartbeatIntervalError` | A malformed heartbeat interval — `http.streaming.heartbeatIntervalMs` at boot, or the per-route option at call time |

All extend `HttpStreamingError`, so `{ exceptions: [HttpStreamingError], handler }` catches the family.

---

## Related

- [Response streaming](./streaming.md) — the mechanics under this page: the lazy producer, backpressure, `request.signal`, mid-stream failure semantics, and the raw escape hatch.
- [Request](./request.md) — `request.lastEventId()` and `request.signal` alongside the rest of the request surface.
- [Response](./response.md) — the buffered body helpers, status, and header API `eventStream()` composes with.
- [HTTP server — Streaming and long-lived connections](../../servers/http.md#streaming-and-long-lived-connections) — Bun's idle timeout, Nginx buffering and read timeouts, and the reverse-proxy deployment picture.
- [Graceful shutdown](../../system/shutdown.md#draining-http-requests) — the drain that ends open event streams proactively, and the rest of the teardown sequence around it.
- [Streams and signed-in users](../../auth/streams.md) — an event stream that ends with its session.
- [Content Negotiation](./content-negotiation.md) — the `MediaType.EventStream` media type in the negotiation vocabulary.
- [Using the session](../../session/using-the-session.md#the-session-closes-as-the-response-is-finalised) — why an event stream's producer reads nothing from the session.
