import { afterEach } from "bun:test";
import { PromiseSettlement } from "#voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

/** How an event stream ended: everything its body held, whether it closed cleanly rather than with an error, and when the end was read. */
export type LiveEventStreamEnding = {
    readonly text: string;
    readonly closedCleanly: boolean;

    /** The `performance.now()` reading taken when the end was read. */
    readonly endedAtMs: number;
};

/** One event a stream sent: its name, and its data parsed as JSON. */
export type LiveStreamEvent = {
    readonly event: string;
    readonly data: unknown;
};

/**
 * An event stream a case holds open over a real socket, as a browser's
 * `EventSource` holds one: the live tier's counterpart of
 * `OpenedEventStream`, which reads one a kernel answered in memory.
 * Suites about what ends a stream need it, since whether the server
 * ended a stream, what it sent first and how it closed are read from
 * outside, as a browser reads them, when the server is another process
 * or a served app.
 *
 * `open()` sends the `GET` with the cookie given and starts reading the
 * body at once, in the background. Every wait it offers waits on the
 * reading itself, and is bounded: `firstEventData()` fails when no
 * event comes within `FIRST_EVENT_BOUND_MS`, and `endingWithin()`
 * answers `null` for a stream still open when its bound passes. A
 * suite calls `installTeardown()` once, which aborts every stream a
 * case opened, so no request is left open on a server the case's
 * teardown stops.
 */
export class LiveEventStream
{
    public static readonly displayName: string = "LiveEventStream";

    /** How long `firstEventData()` waits for the stream's first event. */
    public static readonly FIRST_EVENT_BOUND_MS: number = 5_000;

    /** How long the teardown waits for an aborted stream's reading to settle. */
    private static readonly ABORT_SETTLE_BOUND_MS: number = 2_000;

    private static readonly openedStreams: Set<LiveEventStream> = new Set();

    /** The events read so far, in the order they were sent. */
    public readonly events: LiveStreamEvent[] = [];

    private readonly textDecoder: TextDecoder = new TextDecoder();

    private readonly reading: Promise<LiveEventStreamEnding>;

    /** Resolved when the first event is read. */
    private readonly firstEventArrival: PromiseWithResolvers<void> = Promise.withResolvers<void>();

    private readText: string = "";

    private unparsedText: string = "";

    private ending: LiveEventStreamEnding | null = null;

    private constructor(
        private readonly response: Response,
        private readonly abortController: AbortController
    )
    {
        this.reading = this.readToEnd();
    }

    /**
     * Opens the stream at `address`, sending `cookie` as its `Cookie`
     * header when one is given, and `Sec-Fetch-Site: same-origin`, as a
     * page's `EventSource` does. An answer that is not a stream, such as
     * a `401`, is read to its end at once, and its status says so.
     */
    public static async open(address: string, cookie: string | null): Promise<LiveEventStream>
    {
        const abortController = new AbortController();
        const response = await fetch(address, {
            signal: abortController.signal,
            headers: {
                "Accept": "text/event-stream",
                "Sec-Fetch-Site": "same-origin",
                ...(cookie === null ? {} : { "Cookie": cookie }),
            },
        });
        const stream = new LiveEventStream(response, abortController);

        LiveEventStream.openedStreams.add(stream);

        return stream;
    }

    /** Aborts, after each case of the calling describe block, every stream the case opened, as a browser closing its tab does. */
    public static installTeardown(): void
    {
        afterEach(async () =>
        {
            await LiveEventStream.closeEveryStream();
        });
    }

    /** Aborts every stream opened since the last call, and waits, bounded, for each one's reading to settle. */
    public static async closeEveryStream(): Promise<void>
    {
        const streams = [...LiveEventStream.openedStreams];

        LiveEventStream.openedStreams.clear();

        for (const stream of streams)
        {
            await stream.close();
        }
    }

    /** The status the stream's request was answered with. */
    public get status(): number
    {
        return this.response.status;
    }

    /** The request id the server gave the stream's request, from its `X-Request-Id` header, or `null` when it gave none. */
    public get requestId(): string | null
    {
        return this.response.headers.get("X-Request-Id");
    }

    /** Whether the stream has ended, by the server or by `close()`. */
    public get hasEnded(): boolean
    {
        return this.ending !== null;
    }

    /**
     * The data of the stream's first event, read as `DataType`. Fails
     * when the stream ends first, or sends no event within
     * `FIRST_EVENT_BOUND_MS`.
     */
    public async firstEventData<DataType>(): Promise<DataType>
    {
        const arrivedOrEnded = Promise.race([this.firstEventArrival.promise, this.reading]);

        if (await PromiseSettlement.fulfilledWithin(arrivedOrEnded, LiveEventStream.FIRST_EVENT_BOUND_MS) === false)
        {
            throw new Error(`The stream answered ${this.status} sent no event within ${LiveEventStream.FIRST_EVENT_BOUND_MS} ms.`);
        }

        const firstEvent = this.events[0];

        if (firstEvent === undefined)
        {
            throw new Error(`The stream answered ${this.status} ended before it sent an event. Its body was: ${this.readText}`);
        }

        return firstEvent.data as DataType;
    }

    /** How the stream ended, once it ends within `boundMs`, or `null` when it is still open then. */
    public async endingWithin(boundMs: number): Promise<LiveEventStreamEnding | null>
    {
        await PromiseSettlement.settledWithin(this.reading, boundMs);

        return this.ending;
    }

    /** Aborts the stream's request, and waits, bounded, for its reading to settle. */
    public async close(): Promise<void>
    {
        LiveEventStream.openedStreams.delete(this);
        this.abortController.abort();
        await PromiseSettlement.settledWithin(this.reading, LiveEventStream.ABORT_SETTLE_BOUND_MS);
    }

    private async readToEnd(): Promise<LiveEventStreamEnding>
    {
        let closedCleanly = true;

        try
        {
            if (this.response.body !== null)
            {
                for await (const chunk of this.response.body as unknown as AsyncIterable<Uint8Array>)
                {
                    this.noteText(this.textDecoder.decode(chunk, { stream: true }));
                }
            }
        }
        catch (readFailure)
        {
            closedCleanly = false;
            this.readText += `[errored: ${String(readFailure)}]`;
        }

        const ending: LiveEventStreamEnding = { text: this.readText, closedCleanly: closedCleanly, endedAtMs: performance.now() };

        this.ending = ending;

        return ending;
    }

    private noteText(decodedText: string): void
    {
        this.readText += decodedText;
        this.unparsedText += decodedText;

        const frames = this.unparsedText.split("\n\n");

        this.unparsedText = frames.pop() ?? "";

        for (const frame of frames)
        {
            this.noteFrame(frame);
        }
    }

    /** Keeps a frame that names an event and carries data; a comment frame, such as a heartbeat, is part of the text only. */
    private noteFrame(frame: string): void
    {
        const lines = frame.split("\n");
        const eventName = lines.find((line) => line.startsWith("event: "))?.slice("event: ".length);
        const dataText = lines.filter((line) => line.startsWith("data: ")).map((line) => line.slice("data: ".length)).join("\n");

        if (eventName === undefined || dataText === "")
        {
            return;
        }

        this.events.push({ event: eventName, data: JSON.parse(dataText) });
        this.firstEventArrival.resolve();
    }
}
