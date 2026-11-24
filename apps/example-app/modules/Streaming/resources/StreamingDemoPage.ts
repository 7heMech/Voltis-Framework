import { StreamedBodyReader } from './StreamedBodyReader';

/**
 * The streaming demo page's script. Each panel the view renders calls the
 * route its `data-url` names, and writes what arrives into its output as
 * it arrives.
 *
 * It calls the routes with `fetch()` and `EventSource`, not with
 * `voltis/client`, which reads a whole JSON answer: these answers are
 * read a piece at a time. So the two `POST`s send the CSRF token
 * themselves, from the page's `csrf-token` meta tag, in the header the
 * client sends it in.
 *
 * Everything written to the page goes in as text, never as HTML, so
 * nothing a stream sends can add markup to the page.
 */
export class StreamingDemoPage
{
    private static readonly CSRF_HEADER_NAME: string = 'X-CSRF-Token';

    private readonly page: Document;

    /** The event feed's connection, while the panel has one open. */
    private feedSource: EventSource | null;

    /** The token stream's request, while one is being read. */
    private tokenRequest: AbortController | null;

    public constructor(page: Document)
    {
        this.page = page;
        this.feedSource = null;
        this.tokenRequest = null;
    }

    /** Wire each panel's buttons to the route the panel names. */
    public start(): void
    {
        this.startTextPanel('text');
        this.startTextPanel('relay');
        this.startProgressiveHtmlPanel();
        this.startEventFeedPanel();
        this.startTokenStreamPanel();
        this.startUploadPanel();
    }

    private startTextPanel(panelName: string): void
    {
        const panel = this.panel(panelName);
        const startButton = this.button(panel, 'start');

        startButton.addEventListener('click', () =>
        {
            void this.readTextStream(this.urlOf(panel), startButton, this.outputOf(panel));
        });
    }

    private startProgressiveHtmlPanel(): void
    {
        const panel = this.panel('slow');
        const frame = this.part<HTMLIFrameElement>(panel, '[data-frame]');

        this.button(panel, 'start').addEventListener('click', () =>
        {
            this.loadIntoFrame(frame, this.urlOf(panel));
        });
    }

    private startEventFeedPanel(): void
    {
        const panel = this.panel('events');
        const output = this.outputOf(panel);

        this.button(panel, 'connect').addEventListener('click', () =>
        {
            this.connectFeed(this.urlOf(panel), output);
        });

        this.button(panel, 'disconnect').addEventListener('click', () =>
        {
            this.disconnectFeed(output);
        });
    }

    private startTokenStreamPanel(): void
    {
        const panel = this.panel('chat');

        this.button(panel, 'ask').addEventListener('click', () =>
        {
            void this.readTokenStream(this.urlOf(panel), this.outputOf(panel));
        });

        this.button(panel, 'abort').addEventListener('click', () =>
        {
            this.tokenRequest?.abort();
        });
    }

    private startUploadPanel(): void
    {
        const panel = this.panel('upload');
        const sendButton = this.button(panel, 'send');

        sendButton.addEventListener('click', () =>
        {
            void this.sendFile(this.urlOf(panel), this.part<HTMLInputElement>(panel, '[data-input]'), sendButton, this.outputOf(panel));
        });
    }

    /**
     * Read a plain streamed body, writing each piece as it arrives with
     * how long after the request it came. A piece is shown as a quoted
     * string, so its line breaks show where one piece ends.
     */
    private async readTextStream(url: string, startButton: HTMLButtonElement, output: HTMLElement): Promise<void>
    {
        startButton.disabled = true;
        output.replaceChildren();
        const requestedAt = performance.now();

        try
        {
            const response = await fetch(url);

            if (response.ok === false)
            {
                this.writeLine(output, `The server answered ${ response.status }.`);
                return;
            }

            for await (const piece of StreamedBodyReader.textPieces(response))
            {
                this.writeLine(output, `+${ Math.round(performance.now() - requestedAt) } ms  ${ JSON.stringify(piece) }`);
            }

            this.writeLine(output, '-- end of the body --');
        }
        catch (error)
        {
            this.writeFailure(output, error);
        }
        finally
        {
            startButton.disabled = false;
        }
    }

    /** Show the frame and load the progressive page into it, again if it was loaded before. */
    private loadIntoFrame(frame: HTMLIFrameElement, url: string): void
    {
        frame.hidden = false;
        frame.src = url;
    }

    /**
     * Open a new connection to the event feed. The browser reconnects by
     * itself each time the server ends the stream, sending the last id it
     * saw, so the feed carries on from there.
     */
    private connectFeed(url: string, output: HTMLElement): void
    {
        this.feedSource?.close();
        output.replaceChildren();

        const feedSource = new EventSource(url);
        this.feedSource = feedSource;

        feedSource.addEventListener('feed', (event) =>
        {
            const payload = JSON.parse(event.data) as { readonly entry: string };
            this.writeLine(output, `feed #${ event.lastEventId }: ${ payload.entry }`);
        });

        feedSource.addEventListener('done', (event) =>
        {
            this.writeLine(output, `-- ${ event.data } --`);
            feedSource.close();
        });

        feedSource.addEventListener('error', () =>
        {
            if (feedSource.readyState === EventSource.CONNECTING)
            {
                this.writeLine(output, '-- the server ended the stream; reconnecting with Last-Event-ID --');
            }
            else
            {
                this.writeLine(output, '-- the connection closed --');
            }
        });
    }

    private disconnectFeed(output: HTMLElement): void
    {
        if (this.feedSource === null)
        {
            return;
        }

        this.feedSource.close();
        this.feedSource = null;
        this.writeLine(output, '-- disconnected --');
    }

    /**
     * Ask for the simulated reply and write each token as it arrives.
     * Asking again aborts the reply being read, and only the newest
     * request writes to the output, so an aborted one cannot write into
     * the reply that replaced it.
     */
    private async readTokenStream(url: string, output: HTMLElement): Promise<void>
    {
        this.tokenRequest?.abort();
        const tokenRequest = new AbortController();
        this.tokenRequest = tokenRequest;
        output.replaceChildren();

        try
        {
            const response = await fetch(url, {
                method: 'POST',
                headers: this.headersForPost('text/event-stream'),
                signal: tokenRequest.signal,
            });

            if (response.ok === false)
            {
                this.writeLine(output, `The server answered ${ response.status }.`);
                return;
            }

            for await (const message of StreamedBodyReader.events(response))
            {
                if (message.event === 'token')
                {
                    output.append((JSON.parse(message.data) as { readonly token: string }).token);
                }
                else if (message.event === 'done')
                {
                    this.writeLine(output, `\n-- ${ message.data } --`);
                }
            }
        }
        catch (error)
        {
            if (this.tokenRequest === tokenRequest)
            {
                this.writeFailure(output, error);
            }
        }
    }

    /**
     * Send the chosen file as the request's body, and write what the
     * server read. The browser sends the file as it reads it from disk,
     * and the server counts it as it arrives.
     */
    private async sendFile(url: string, fileInput: HTMLInputElement, sendButton: HTMLButtonElement, output: HTMLElement): Promise<void>
    {
        output.replaceChildren();
        const file = fileInput.files?.[0] ?? null;

        if (file === null)
        {
            this.writeLine(output, 'Choose a file first.');
            return;
        }

        sendButton.disabled = true;
        this.writeLine(output, `Sending ${ file.name } (${ file.size } bytes)…`);

        try
        {
            const response = await fetch(url, {
                method: 'POST',
                headers: this.headersForPost('application/json'),
                body: file,
            });
            const answer: unknown = await response.json();

            if (response.ok === false)
            {
                this.writeLine(output, `The server answered ${ response.status }: ${ JSON.stringify(answer) }`);
                return;
            }

            const counts = answer as {
                readonly receivedBytes: number;
                readonly chunkCount: number;
                readonly largestChunkBytes: number;
            };
            this.writeLine(
                output,
                `The server read ${ counts.receivedBytes } bytes in ${ counts.chunkCount } pieces, `
                    + `the largest ${ counts.largestChunkBytes } bytes.`
            );
        }
        catch (error)
        {
            this.writeFailure(output, error);
        }
        finally
        {
            sendButton.disabled = false;
        }
    }

    /** The headers for a `POST`: what it accepts, and the session's CSRF token. */
    private headersForPost(accept: string): Headers
    {
        const csrfToken = this.page.querySelector('meta[name="csrf-token"]')?.getAttribute('content') ?? null;

        if (csrfToken === null)
        {
            throw new Error('The page has no csrf-token meta tag, so a POST would be sent without the CSRF token.');
        }

        return new Headers({ 'Accept': accept, [StreamingDemoPage.CSRF_HEADER_NAME]: csrfToken });
    }

    private writeLine(output: HTMLElement, line: string): void
    {
        output.append(`${ line }\n`);
    }

    private writeFailure(output: HTMLElement, error: unknown): void
    {
        if (error instanceof DOMException && error.name === 'AbortError')
        {
            this.writeLine(output, '\n-- aborted --');
        }
        else
        {
            this.writeLine(output, `-- failed: ${ error instanceof Error ? error.message : String(error) } --`);
        }
    }

    private panel(panelName: string): HTMLElement
    {
        const panel = this.page.querySelector<HTMLElement>(`[data-demo="${ panelName }"]`);

        if (panel === null)
        {
            throw new Error(`The page has no "${ panelName }" panel.`);
        }

        return panel;
    }

    private part<ElementType extends Element>(panel: HTMLElement, selector: string): ElementType
    {
        const element = panel.querySelector<ElementType>(selector);

        if (element === null)
        {
            throw new Error(`The "${ panel.dataset.demo }" panel has no ${ selector } element.`);
        }

        return element;
    }

    private button(panel: HTMLElement, action: string): HTMLButtonElement
    {
        return this.part<HTMLButtonElement>(panel, `[data-action="${ action }"]`);
    }

    private outputOf(panel: HTMLElement): HTMLElement
    {
        return this.part<HTMLElement>(panel, '[data-output]');
    }

    private urlOf(panel: HTMLElement): string
    {
        const url = panel.dataset.url;

        if (url === undefined)
        {
            throw new Error(`The "${ panel.dataset.demo }" panel has no data-url.`);
        }

        return url;
    }
}
