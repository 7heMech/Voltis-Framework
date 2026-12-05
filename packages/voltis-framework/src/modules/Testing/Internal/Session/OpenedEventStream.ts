import { afterEach } from "bun:test";
import type { SentRequest } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { PromiseSettlement } from "@voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

/** The body an event stream gave once it had ended, and whether it closed cleanly rather than with an error. */
export type EventStreamEnding = {
    readonly text: string;
    readonly closedCleanly: boolean;
};

/**
 * What the stream's body is read through. Written out rather than named
 * as the platform's reader type, since Bun's own reader type adds a
 * method the web streams one lacks, and the two do not match.
 */
type EventStreamBodyReader = {
    readonly read: () => Promise<{ readonly done: boolean; readonly value?: Uint8Array | undefined }>;
    readonly cancel: (reason?: unknown) => Promise<void>;
};

/**
 * An event stream a case holds open, as a browser's `EventSource` holds
 * one, over a request a `SessionKernelHarness` (or a client over one)
 * sent: its request, and a reader of its body. Suites about what ends a
 * stream need it, since whether the server ended a stream, what it sent
 * first and what it sent last are read from outside, as a browser reads
 * them, and its producer starts only once its body is read.
 *
 * Every read waits at most `READ_BOUND_MS`, so a stream that never sends
 * or never ends fails its case instead of hanging it. A suite calls
 * `installTeardown()` once, which cancels every stream a case opened and
 * did not read to its end, so no producer is left waiting.
 */
export class OpenedEventStream
{
    public static readonly displayName: string = "OpenedEventStream";

    /** How long a read waits for the stream's first event, or for a stream that has ended to give up the rest of its body. */
    public static readonly READ_BOUND_MS: number = 1_000;

    private static readonly openedStreams: OpenedEventStream[] = [];

    private readonly bodyReader: EventStreamBodyReader;

    private readonly textDecoder: TextDecoder = new TextDecoder();

    private bufferedText: string = "";

    private constructor(public readonly sent: SentRequest)
    {
        if (sent.response.body === null)
        {
            throw new Error("The stream's answer has no body.");
        }

        this.bodyReader = sent.response.body.getReader();
    }

    /** The stream `sent` answered with. Fails when it was answered with anything but a `200`. */
    public static over(sent: SentRequest): OpenedEventStream
    {
        if (sent.response.status !== 200)
        {
            throw new Error(`The stream at ${sent.context.request.path} was answered with ${sent.response.status}.`);
        }

        const stream = new OpenedEventStream(sent);

        OpenedEventStream.openedStreams.push(stream);

        return stream;
    }

    /** Cancels, after each case of the calling describe block, every stream the case opened, as a browser closing its tab does. */
    public static installTeardown(): void
    {
        afterEach(async () =>
        {
            await OpenedEventStream.closeEveryStream();
        });
    }

    /** Cancels every stream opened since the last call that has not been read to its end. */
    public static async closeEveryStream(): Promise<void>
    {
        for (const stream of OpenedEventStream.openedStreams.splice(0))
        {
            await PromiseSettlement.settledWithin(stream.bodyReader.cancel(), OpenedEventStream.READ_BOUND_MS);
        }
    }

    /** Whether the server has ended the stream. */
    public get isEnded(): boolean
    {
        const engine = this.sent.context.response.streamedBodyEngine;

        if (engine === null)
        {
            throw new Error("The stream's answer is not streamed.");
        }

        return engine.isEnded;
    }

    /** The `Cookie` header the stream's request carried. */
    public get cookieHeader(): string | null
    {
        return this.sent.context.request.header("Cookie");
    }

    /**
     * Reads the body until its first event, which starts the producer,
     * and answers that event's `data`, parsed as JSON and read as
     * `DataType`, or `null` when the event had none. Fails when no event
     * comes within the bound.
     */
    public async firstEventData<DataType>(): Promise<DataType>
    {
        const reading = this.readFirstEventData();

        if (await PromiseSettlement.fulfilledWithin(reading, OpenedEventStream.READ_BOUND_MS) === false)
        {
            throw new Error("The stream's producer sent no event.");
        }

        return await reading as DataType;
    }

    /** Reads the rest of the body of a stream that has ended. Fails when it does not end within the bound. */
    public async ending(): Promise<EventStreamEnding>
    {
        const reading = this.readToEnd();

        if (await PromiseSettlement.fulfilledWithin(reading, OpenedEventStream.READ_BOUND_MS) === false)
        {
            throw new Error("The stream did not end.");
        }

        return await reading;
    }

    private async readFirstEventData(): Promise<unknown>
    {
        while (this.bufferedText.includes("\n\n") === false)
        {
            const chunk = await this.bodyReader.read();

            if (chunk.done)
            {
                throw new Error("The stream ended before its producer sent an event.");
            }

            this.bufferedText += this.textDecoder.decode(chunk.value, { stream: true });
        }

        const [firstFrame = "", ...laterFrames] = this.bufferedText.split("\n\n");
        const dataLine = firstFrame.split("\n").find((line) => line.startsWith("data: ")) ?? "data: null";

        this.bufferedText = laterFrames.join("\n\n");

        return JSON.parse(dataLine.slice("data: ".length));
    }

    private async readToEnd(): Promise<EventStreamEnding>
    {
        let text = this.bufferedText;

        this.bufferedText = "";

        try
        {
            for (;;)
            {
                const chunk = await this.bodyReader.read();

                if (chunk.done)
                {
                    return { text: text, closedCleanly: true };
                }

                text += this.textDecoder.decode(chunk.value, { stream: true });
            }
        }
        catch (streamError)
        {
            return { text: `${text}[errored: ${String(streamError)}]`, closedCleanly: false };
        }
    }
}
