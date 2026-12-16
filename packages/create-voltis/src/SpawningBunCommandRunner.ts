import type { BunCommandRunner } from "./Contracts/BunCommandRunner";
import type { CommandOutput } from "./Contracts/CommandOutput";
import { TerminalTextSanitiser } from "./TerminalTextSanitiser";
import type { ChildCommandExit } from "./Types/ChildCommandExit";

/**
 * Runs a Bun command as a child process, with the Bun that runs this
 * command, and relays its output, sanitised, as it arrives. The child is
 * given no environment of its own, so it gets the one this process was
 * started with, and no input, so a command that would ask a question
 * fails instead of waiting for an answer no one is there to give.
 */
export class SpawningBunCommandRunner implements BunCommandRunner
{
    private readonly output: CommandOutput;

    public constructor(output: CommandOutput)
    {
        this.output = output;
    }

    public async run(bunArguments: readonly string[], workingDirectory: string): Promise<ChildCommandExit>
    {
        const childProcess = Bun.spawn({
            cmd: [process.execPath, ...bunArguments],
            cwd: workingDirectory,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
        });

        await Promise.all([
            this.relay(childProcess.stdout, (text) => this.output.write(text)),
            this.relay(childProcess.stderr, (text) => this.output.writeError(text)),
            childProcess.exited,
        ]);

        return { exitCode: childProcess.exitCode, signalCode: SpawningBunCommandRunner.signalNameOf(childProcess.signalCode) };
    }

    /** Bun names a signal, or numbers one the platform has no name for, such as a Linux real-time signal. */
    private static signalNameOf(signalCode: NodeJS.Signals | number | null): string | null
    {
        return typeof signalCode === "number" ? `signal ${signalCode}` : signalCode;
    }

    /** Writes a stream's text as it arrives, decoding a character split across two chunks whole. */
    private async relay(stream: ReadableStream<Uint8Array>, writeText: (text: string) => void): Promise<void>
    {
        const decoder = new TextDecoder("utf-8");

        for await (const chunk of stream)
        {
            writeText(TerminalTextSanitiser.sanitiseMultiline(decoder.decode(chunk, { stream: true })));
        }

        writeText(TerminalTextSanitiser.sanitiseMultiline(decoder.decode()));
    }
}
