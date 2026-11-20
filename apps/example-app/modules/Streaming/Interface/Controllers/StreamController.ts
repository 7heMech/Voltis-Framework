import { Context, Controller, HttpResponse, ServerSentEvent, bindController } from 'voltis/http';
import { StreamingDemoView } from '@modules/Streaming/Interface/Views/StreamingDemoView';

/**
 * Worked examples of the streaming trio: `response.stream()` (callback and
 * relay forms), `response.eventStream()` with ids / named events / comments /
 * `Last-Event-ID` resume, and `stream.signal` cancelling simulated upstream
 * work the moment the client disconnects. The demo page, a view, calls each
 * of them from the browser.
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
     * An HTML page you can watch arrive in a browser, which the demo page
     * shows in a frame. Two things make the pacing visible: browsers hold
     * off progressive rendering until roughly the first kilobyte arrives,
     * so the first chunk carries ~1KB of HTML-comment padding to push past
     * that threshold; and each subsequent chunk is timestamped and slow
     * enough (700ms) to see paint-by-paint.
     *
     * The page is written as strings, not as a view: a view renders its
     * page whole before any of it is sent. So its <style> tag carries the
     * request's nonce itself, which the engine stamps on a view's tags:
     * the app's content security policy allows only the styles that carry
     * it. A `style` attribute could not be allowed that way, since a nonce
     * belongs to a tag.
     */
    public async slowDemo(context: Context): Promise<HttpResponse>
    {
        // Read before the stream starts, so the policy header, which is
        // sent ahead of the first chunk, carries the same nonce.
        const cspNonce = context.cspNonce;

        return context.response.stream(async (stream) =>
        {
            await stream.write(
                '<!doctype html><html><head><meta charset="utf-8"><title>Slow stream</title>'
                + `<style nonce="${cspNonce}">body { font-family: system-ui, sans-serif; padding: 2rem; }</style></head>`
                + '<body>'
                + `<!-- ${'streaming-render-padding '.repeat(48)} -->`
                + '<h1>Watch the chunks arrive</h1>'
            );

            const firstChunkSentAt = performance.now();

            for (let chunk = 1; chunk <= 8; chunk++)
            {
                const elapsedMilliseconds = Math.round(performance.now() - firstChunkSentAt);
                await stream.write(`<p>chunk ${chunk} of 8, sent ${elapsedMilliseconds} ms after the first</p>`);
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
     * per chunk. It answers with the bytes read, how many chunks they came
     * in, and the largest chunk's size. Try it with a chunked upload, or
     * send a file from the demo page:
     *
     *     curl --data-binary @some-file -H 'Transfer-Encoding: chunked' \
     *          -H 'Accept: application/json' http://localhost:PORT/streaming/upload
     */
    public async upload(context: Context): Promise<HttpResponse>
    {
        const bodyStream = context.request.bodyStream();
        let chunkCount = 0;
        let largestChunkBytes = 0;

        for await (const chunk of bodyStream)
        {
            chunkCount += 1;
            largestChunkBytes = Math.max(largestChunkBytes, chunk.byteLength);
        }

        return context.response.json({
            receivedBytes: bodyStream.bytesRead,
            chunkCount: chunkCount,
            largestChunkBytes: largestChunkBytes,
        });
    }

    /**
     * The demo page: a view whose script calls each route above from the
     * browser and shows what arrives, as it arrives.
     */
    public async demoPage(context: Context): Promise<HttpResponse>
    {
        return context.response.view(StreamingDemoView);
    }

    private static pause(milliseconds: number): Promise<void>
    {
        return new Promise((resolve) => setTimeout(resolve, milliseconds));
    }
}

export const StreamController = bindController(StreamControllerDefinition);
