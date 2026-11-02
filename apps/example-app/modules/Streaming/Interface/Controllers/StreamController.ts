import { Context, Controller, HttpResponse, ServerSentEvent, bindController } from 'voltis/http';

/**
 * Worked examples of the streaming trio: `response.stream()` (callback and
 * relay forms), `response.eventStream()` with ids / named events / comments /
 * `Last-Event-ID` resume, and `stream.signal` cancelling simulated upstream
 * work the moment the client disconnects.
 */
export class StreamControllerDefinition extends Controller
{
    public static readonly displayName: string = 'StreamController';

    // The finite event feed `/streaming/events` serves — small enough that a
    // curl shows the whole story, resumable via Last-Event-ID mid-way.
    private static readonly FEED: readonly string[] = [
        'first entry',
        'second entry',
        'third entry',
        'fourth entry',
        'fifth entry',
    ];

    private static readonly CHAT_TOKENS: readonly string[] =
        'Streaming responses let Voltis send each token the moment it exists, instead of buffering the whole reply.'
            .split(' ');

    /**
     * Chunked text via the producer callback — each write is delivered as it
     * happens. `curl -N http://localhost:PORT/streaming/text` shows the lines
     * arriving ~200ms apart rather than as one buffered body.
     */
    public async streamText(context: Context): Promise<HttpResponse>
    {
        return context.response.stream(async (stream) =>
        {
            for (let line = 1; line <= 5; line++)
            {
                await stream.write(`line ${line} of 5\n`);
                await StreamControllerDefinition.pause(200);
            }

            await stream.write('done\n');
        }, { contentType: 'text/plain' });
    }

    /**
     * A stream you can WATCH arrive in a browser tab. Two things make the
     * pacing visible where `/streaming/text` looks instant: browsers hold
     * off progressive rendering until roughly the first kilobyte arrives,
     * so the first chunk carries ~1KB of HTML-comment padding to push past
     * that threshold; and each subsequent chunk is timestamped and slow
     * enough (700ms) to see paint-by-paint.
     */
    public async slowDemo(context: Context): Promise<HttpResponse>
    {
        return context.response.stream(async (stream) =>
        {
            await stream.write(
                '<!doctype html><html><head><meta charset="utf-8"><title>Slow stream</title></head>'
                + '<body style="font-family: system-ui, sans-serif; padding: 2rem;">'
                + `<!-- ${'streaming-render-padding '.repeat(48)} -->`
                + '<h1>Watch the chunks arrive</h1>'
            );

            for (let chunk = 1; chunk <= 8; chunk++)
            {
                await stream.write(`<p>chunk ${chunk} of 8 — ${new Date().toISOString().slice(11, 23)}</p>`);
                await StreamControllerDefinition.pause(700);
            }

            await stream.write('<p><strong>done</strong></p></body></html>');
        }, { contentType: 'text/html' });
    }

    /**
     * The relay form — an existing ReadableStream handed straight through.
     * Here the source is generated in-process; an upstream `fetch(...).body`
     * relays identically (see the streaming docs for that exact shape).
     */
    public async relay(context: Context): Promise<HttpResponse>
    {
        const source = new ReadableStream<string>({
            start: function (controller)
            {
                controller.enqueue('relayed: alpha\n');
                controller.enqueue('relayed: beta\n');
                controller.enqueue('relayed: gamma\n');
                controller.close();
            },
        });

        return context.response.stream(source, { contentType: 'text/plain' });
    }

    /**
     * Server-sent events with ids, a named event type, and a comment frame.
     * On reconnect, EventSource sends back the last id it saw and the feed
     * resumes from the next entry:
     *
     *     curl -N http://localhost:PORT/streaming/events
     *     curl -N -H 'Last-Event-ID: 3' http://localhost:PORT/streaming/events
     *
     * `?drop=2` makes the server END the stream after every 2 events without
     * the `done` event — a deliberate mid-feed drop. That is what makes
     * resume VISIBLE in a browser: `Last-Event-ID` only rides the AUTOMATIC
     * reconnections of a live EventSource object (a manual `new EventSource`
     * always starts fresh, per spec), so the demo page connects with
     * `?drop=2` and the browser reconnects-and-resumes on its own.
     */
    public async events(context: Context): Promise<HttpResponse>
    {
        const lastSeenId = Number(context.request.lastEventId() ?? '0');
        const resumeFrom = Number.isInteger(lastSeenId) && lastSeenId > 0 ? lastSeenId : 0;

        const dropSetting = Number(context.request.query.get('drop') ?? '0');
        const dropAfter = Number.isInteger(dropSetting) && dropSetting > 0 ? dropSetting : 0;

        return context.response.eventStream(async (stream) =>
        {
            await stream.comment(resumeFrom === 0 ? 'fresh connection' : `resuming after id ${resumeFrom}`);

            let sentOnThisConnection = 0;

            for (let index = resumeFrom; index < StreamControllerDefinition.FEED.length; index++)
            {
                if (dropAfter > 0 && sentOnThisConnection === dropAfter)
                {
                    // End the stream mid-feed WITHOUT the done event: the
                    // browser treats it as a dropped connection and
                    // auto-reconnects with Last-Event-ID.
                    return;
                }

                await stream.send(
                    ServerSentEvent.create(
                        { entry: StreamControllerDefinition.FEED[index] },
                        // retry: snappy auto-reconnect for the drop demo.
                        { event: 'feed', id: String(index + 1), retry: 750 }
                    )
                );
                sentOnThisConnection++;
                await StreamControllerDefinition.pause(400);
            }

            await stream.send('end of feed', { event: 'done' });
            stream.close();
        });
    }

    /**
     * A simulated LLM token stream — the hi-jenny shape. The loop watches
     * `stream.signal` (the same instance as `context.request.signal`), so
     * closing the tab or aborting the fetch stops the "upstream" work
     * immediately instead of paying for tokens nobody will see.
     */
    public async chat(context: Context): Promise<HttpResponse>
    {
        return context.response.eventStream(async (stream) =>
        {
            for (const token of StreamControllerDefinition.CHAT_TOKENS)
            {
                if (stream.signal.aborted)
                {
                    return;
                }

                await stream.send({ token: `${token} ` }, { event: 'token' });
                await StreamControllerDefinition.pause(120);
            }

            await stream.send('[DONE]', { event: 'done' });
        });
    }

    /**
     * The inbound sibling of the routes above: `request.bodyStream()` reads
     * the request body chunk by chunk as it arrives, buffering nothing beyond
     * the chunk in flight, with the route's `.maxBodySize(...)` cap enforced
     * per chunk. Try it with a chunked upload:
     *
     *     curl --data-binary @some-file -H 'Transfer-Encoding: chunked' \
     *          -H 'Accept: application/json' http://localhost:PORT/streaming/upload
     */
    public async upload(context: Context): Promise<HttpResponse>
    {
        const bodyStream = context.request.bodyStream();
        let chunkCount = 0;

        for await (const _ of bodyStream)
        {
            chunkCount += 1;
        }

        return context.response.json({
            receivedBytes: bodyStream.bytesRead,
            chunkCount: chunkCount,
        });
    }

    /**
     * A minimal browser client for the two SSE routes: an EventSource
     * consuming `/streaming/events` (with automatic reconnect + resume) and a
     * fetch-reader consuming the simulated LLM stream.
     */
    public async demoPage(context: Context): Promise<HttpResponse>
    {
        return context.response.html(StreamControllerDefinition.DEMO_PAGE);
    }

    private static pause(milliseconds: number): Promise<void>
    {
        return new Promise((resolve) => setTimeout(resolve, milliseconds));
    }

    // TODO: Update this to how a Voltis frontend should work once frontend lands fully
    private static readonly DEMO_PAGE: string = `<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <title>Voltis streaming demo</title>
    <style>
        body { font-family: system-ui, sans-serif; max-width: 640px; margin: 2rem auto; padding: 0 1rem; }
        pre { background: #f4f4f5; border-radius: 6px; padding: 1rem; min-height: 4rem; white-space: pre-wrap; }
        button { margin-right: 0.5rem; }
    </style>
</head>
<body>
    <h1>Voltis streaming demo</h1>

    <h2>Server-sent events (EventSource)</h2>
    <p>Connects to <code>/streaming/events?drop=2</code> — the server deliberately drops the stream after every 2 events, and the browser auto-reconnects with <code>Last-Event-ID</code>, resuming where it left off. That is the only path the header rides: clicking Connect after a Disconnect creates a <em>new</em> EventSource, which per spec always starts fresh from #1.</p>
    <button id="connect">Connect</button>
    <button id="disconnect">Disconnect</button>
    <pre id="events"></pre>

    <h2>Progressive HTML stream</h2>
    <p>Open <a href="/streaming/slow" target="_blank">/streaming/slow</a> in a new tab and watch the chunks paint as they arrive (~700ms apart).</p>

    <h2>Simulated LLM stream</h2>
    <p>Reads the <code>/streaming/chat</code> token stream with a fetch reader. Abort mid-stream to fire <code>request.signal</code> on the server.</p>
    <button id="ask">Ask</button>
    <button id="abort">Abort</button>
    <pre id="chat"></pre>

    <script>
        const eventsOutput = document.getElementById('events');
        const chatOutput = document.getElementById('chat');
        let feedSource = null;
        let chatController = null;

        document.getElementById('connect').addEventListener('click', () => {
            feedSource?.close();
            eventsOutput.textContent = '';
            feedSource = new EventSource('/streaming/events?drop=2');
            feedSource.addEventListener('feed', (event) => {
                eventsOutput.textContent += 'feed #' + event.lastEventId + ': ' + JSON.parse(event.data).entry + '\\n';
            });
            feedSource.addEventListener('error', () => {
                if (feedSource.readyState === EventSource.CONNECTING) {
                    eventsOutput.textContent += '-- server dropped the stream; auto-reconnecting with Last-Event-ID --\\n';
                }
            });
            feedSource.addEventListener('done', () => {
                eventsOutput.textContent += '-- done --\\n';
                feedSource.close();
            });
        });

        document.getElementById('disconnect').addEventListener('click', () => feedSource?.close());

        document.getElementById('ask').addEventListener('click', async () => {
            chatController?.abort();
            chatController = new AbortController();
            chatOutput.textContent = '';

            const response = await fetch('/streaming/chat', { method: 'POST', signal: chatController.signal });
            const reader = response.body.getReader();
            const decoder = new TextDecoder();

            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    for (const match of decoder.decode(value).matchAll(/^data: (.*)$/gm)) {
                        const data = match[1];
                        chatOutput.textContent += data.startsWith('{') ? JSON.parse(data).token : '\\n' + data;
                    }
                }
            } catch { /* aborted */ }
        });

        document.getElementById('abort').addEventListener('click', () => chatController?.abort());
    </script>
</body>
</html>`;
}

export const StreamController = bindController(StreamControllerDefinition);
