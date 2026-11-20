import { View, html } from 'voltis/view';
import { SiteLayout } from '@shared/Interface/Views/Layouts/SiteLayout';

/**
 * The streaming demo: one page that calls each of the module's streaming
 * routes from the browser and shows what arrives, as it arrives.
 *
 * The page is a view, and its script is a front-end entry,
 * `modules/Streaming/resources/streaming-demo.ts`, which assets() loads
 * from the front-end build, or from Vite's development server under
 * `bun run dev`. Each panel carries its route's address in a `data-url`
 * attribute, written by route(), so the script names no path itself.
 *
 * The script sends the CSRF token from the meta tag csrfMetaTag() writes
 * with each `POST`, as `voltis/client` does. The page's styles and both
 * tags are pushed to the layout's `head` stack, and the engine stamps
 * the request's nonce on the <style> and <script> tags.
 */
export class StreamingDemoView extends View
{
    public render(): View<object>
    {
        this.pushTo('head', html`
            ${ this.csrfMetaTag() }
            ${ this.assets('modules/Streaming/resources/streaming-demo.ts') }
            <style>
                .demo {
                    margin-top: 2rem;
                    padding: 1.25rem 1.5rem;
                    border: 1px solid #E2E8F0;
                    border-radius: 0.75rem;
                    background: #FFFFFF;
                }

                .demo h2 {
                    margin: 0 0 0.5rem;
                    font-size: 1.25rem;
                }

                .demo-actions {
                    display: flex;
                    flex-wrap: wrap;
                    align-items: center;
                    gap: 0.75rem;
                    margin-top: 1rem;
                }

                .demo-actions .button {
                    margin-top: 0;
                }

                .button-secondary {
                    color: #0F172A;
                    background: #E2E8F0;
                }

                .demo-output {
                    min-height: 4rem;
                    margin: 1rem 0 0;
                    padding: 0.75rem 1rem;
                    border-radius: 0.5rem;
                    font-size: 0.875rem;
                    background: #F1F5F9;
                    white-space: pre-wrap;
                    overflow-wrap: anywhere;
                }

                .demo-frame {
                    display: block;
                    width: 100%;
                    height: 22rem;
                    margin-top: 1rem;
                    border: 1px solid #E2E8F0;
                    border-radius: 0.5rem;
                    background: #FFFFFF;
                }
            </style>
        `);

        return new SiteLayout({
            title: 'Streaming',
            content: html`
                <h1>Streaming</h1>
                <p>
                    Each panel calls one of this module's streaming routes and shows what arrives,
                    as it arrives. The routes are in
                    <code>modules/Streaming/Interface/Routes/streaming.routes.ts</code>, and each
                    of them also answers <code>curl -N</code>.
                </p>

                <section class="demo" data-demo="text" data-url="${ this.route('streaming.text') }">
                    <h2>Chunked text</h2>
                    <p>
                        <code>response.stream()</code> with a producer: each <code>stream.write()</code>
                        is sent as it happens, about 200 ms apart. The page reads the body piece by
                        piece and notes when each piece arrived.
                    </p>
                    <div class="demo-actions">
                        <button class="button" type="button" data-action="start">Start</button>
                    </div>
                    <pre class="demo-output" data-output></pre>
                </section>

                <section class="demo" data-demo="relay" data-url="${ this.route('streaming.relay') }">
                    <h2>A relayed stream</h2>
                    <p>
                        <code>response.stream()</code> given a <code>ReadableStream</code>, which it
                        sends on as it is, as it would an upstream <code>fetch()</code> body. Its
                        three pieces are ready at once, so they often arrive in a single read.
                    </p>
                    <div class="demo-actions">
                        <button class="button" type="button" data-action="start">Start</button>
                    </div>
                    <pre class="demo-output" data-output></pre>
                </section>

                <section class="demo" data-demo="slow" data-url="${ this.route('streaming.slow') }">
                    <h2>Progressive HTML</h2>
                    <p>
                        An HTML page sent in chunks about 700 ms apart, which the browser paints as
                        each one arrives. A view renders its page whole before it is sent, so this
                        page is written as strings in the controller.
                    </p>
                    <div class="demo-actions">
                        <button class="button" type="button" data-action="start">Start</button>
                        <a href="${ this.route('streaming.slow') }" target="_blank" rel="noopener">Open it in a new tab</a>
                    </div>
                    <iframe class="demo-frame" title="The progressive HTML stream" hidden data-frame></iframe>
                </section>

                <section class="demo" data-demo="events" data-url="${ this.route('streaming.events', { drop: 2 }) }">
                    <h2>Server-sent events that resume</h2>
                    <p>
                        <code>response.eventStream()</code> with ids, a named event and a comment.
                        The server ends the stream after every two events (<code>?drop=2</code>), and
                        the browser's <code>EventSource</code> reconnects by itself, sending the last
                        id it saw in <code>Last-Event-ID</code>, so the feed carries on where it
                        stopped. Only those reconnections send the header: Connect after Disconnect
                        opens a new <code>EventSource</code>, which starts from the first entry.
                    </p>
                    <div class="demo-actions">
                        <button class="button" type="button" data-action="connect">Connect</button>
                        <button class="button button-secondary" type="button" data-action="disconnect">Disconnect</button>
                    </div>
                    <pre class="demo-output" data-output></pre>
                </section>

                <section class="demo" data-demo="chat" data-url="${ this.route('streaming.chat') }">
                    <h2>A token stream</h2>
                    <p>
                        A simulated language-model reply over server-sent events, read with
                        <code>fetch()</code> since the route takes a <code>POST</code>. Abort ends the
                        request, which the server sees through <code>stream.signal</code>, and it
                        stops making tokens.
                    </p>
                    <div class="demo-actions">
                        <button class="button" type="button" data-action="ask">Ask</button>
                        <button class="button button-secondary" type="button" data-action="abort">Abort</button>
                    </div>
                    <pre class="demo-output" data-output></pre>
                </section>

                <section class="demo" data-demo="upload" data-url="${ this.route('streaming.upload') }">
                    <h2>A streamed upload</h2>
                    <p>
                        <code>request.bodyStream()</code> reads a request's body as it arrives, holding
                        one piece at a time. Send a file of up to 64 MiB, the route's limit, and the
                        server answers with how many bytes it read, in how many pieces, and the
                        largest piece's size.
                    </p>
                    <div class="demo-actions">
                        <input type="file" data-input>
                        <button class="button" type="button" data-action="send">Send</button>
                    </div>
                    <pre class="demo-output" data-output></pre>
                </section>
            `,
        });
    }
}
