import type { ConsoleIoStreams } from "#voltis/modules/Console/Io/ConsoleIo";

/**
 * The options of `CapturedConsoleStreams.create()`: whether each
 * captured stream reports itself as a terminal, and how many columns
 * wide the captured stdout says it is. Both streams default to not being
 * terminals, which forces `ConsoleIo`'s non-interactive branch and
 * keeps every rendered line free of terminal-only decoration, and to
 * reporting no width.
 */
export type CapturedConsoleStreamsOptions = {
    readonly stdoutIsTty?: boolean;
    readonly stderrIsTty?: boolean;
    readonly stdoutColumns?: number;
};

/**
 * A pair of in-memory write streams standing in for stdout and
 * stderr, so a test can hand a real `ConsoleIo` its streams and read
 * back exactly what a command rendered. Every byte a command writes
 * is kept, in order, per stream; nothing is interpreted.
 *
 * Build the io from them as the command harnesses do:
 * `new ConsoleIo({ verbosity, interactive: false, ansiMode:
 * AnsiMode.Never }, captured.streams)`.
 */
export class CapturedConsoleStreams
{
    public static readonly displayName: string = "CapturedConsoleStreams";

    public readonly streams: ConsoleIoStreams;

    private stdoutText: string = "";
    private stderrText: string = "";

    private constructor(options: CapturedConsoleStreamsOptions)
    {
        this.streams = {
            stdout: this.createStream(options.stdoutIsTty ?? false, options.stdoutColumns, (chunk) => { this.stdoutText += chunk; }),
            stderr: this.createStream(options.stderrIsTty ?? false, undefined, (chunk) => { this.stderrText += chunk; }),
        };
    }

    public static create(options: CapturedConsoleStreamsOptions = {}): CapturedConsoleStreams
    {
        return new CapturedConsoleStreams(options);
    }

    /** Everything written to the captured stdout so far. */
    public stdout(): string
    {
        return this.stdoutText;
    }

    /** Everything written to the captured stderr so far. */
    public stderr(): string
    {
        return this.stderrText;
    }

    private createStream(isTty: boolean, columns: number | undefined, append: (chunk: string) => void): NodeJS.WriteStream
    {
        return {
            isTTY: isTty,
            columns: columns,
            write: function (chunk: string): boolean
            {
                append(chunk);

                return true;
            },
        } as unknown as NodeJS.WriteStream;
    }
}
