import type { Router } from 'voltis/http';
import { HttpGroup } from 'voltis/http';
import { ByteSize } from 'voltis/utilities';
import { StreamController } from '@modules/Streaming/Interface/Controllers/StreamController';

/**
 * Routes showcasing streaming in both directions: chunked streamed bodies,
 * relayed streams, server-sent events with reconnect resume, disconnect-aware
 * simulated LLM token streaming, and a streamed request-body upload counter.
 * Every GET route here is `curl -N` friendly, and POST `/upload` accepts
 * any body (`--data-binary`). POST `/chat` is in the web group, so it
 * needs the session's CSRF token, which the demo page sends: from `curl`,
 * load the page with a cookie jar first, and send the token its
 * `csrf-token` meta tag holds in an `X-CSRF-Token` header.
 */
export function registerStreamingRoutes(router: Router): void
{
    router.group({ prefix: '/streaming', middleware: [HttpGroup.Web] }, (group) =>
    {
        // The demo page, a view whose script calls each route below from
        // the browser and shows what arrives as it arrives.
        group.get('/', StreamController.demoPage).name('streaming.demo');

        // Chunked text via the stream() producer callback (curl -N friendly;
        // browsers buffer small text bodies, so use /slow to watch it paint).
        group.get('/text', StreamController.streamText).name('streaming.text');

        // Browser-visible progressive rendering — padded HTML + 700ms pacing.
        group.get('/slow', StreamController.slowDemo).name('streaming.slow');

        // The relay form — an existing ReadableStream passed straight through.
        group.get('/relay', StreamController.relay).name('streaming.relay');

        // Server-sent events: named events, ids, a comment frame, and
        // Last-Event-ID resume on reconnect. `?drop=N` ends the stream after
        // every N events so a browser EventSource visibly auto-reconnects
        // and resumes (the only path the Last-Event-ID header rides).
        group.get('/events', StreamController.events).name('streaming.events');

        // Simulated LLM token stream over SSE, honouring stream.signal so a
        // client disconnect stops the "upstream" work immediately.
        group.post('/chat', StreamController.chat).name('streaming.chat');

    });

    // Streamed request-body consumption — request.bodyStream() counts
    // the upload chunk by chunk under a generous per-route cap. It sits
    // outside the web group, with no session and so no CSRF check: any
    // program may post a body here, as `curl --data-binary` does.
    router.post('/streaming/upload', StreamController.upload)
        .maxBodySize(ByteSize.mebibytes(64))
        .name('streaming.upload');
}
