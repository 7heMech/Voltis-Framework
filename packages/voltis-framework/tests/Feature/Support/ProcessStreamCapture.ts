import { spyOn } from "bun:test";

/** What one captured operation wrote to the real process streams, beside its result. */
export type CapturedProcessOutput<ResultType> = {
    readonly result: ResultType;
    readonly stdout: string;
    readonly stderr: string;
};

/**
 * Captures everything written to the real `process.stdout` and
 * `process.stderr` while one async operation runs. On the application
 * tier the console kernel writes through those streams, so a feature
 * test reads a command's output exactly where an operator would. Both
 * streams are restored in a `finally`, so a failing operation — or a
 * failing assertion after it — still reports normally.
 */
export class ProcessStreamCapture
{
    public static readonly displayName: string = "ProcessStreamCapture";

    public static async during<ResultType>(work: () => Promise<ResultType>): Promise<CapturedProcessOutput<ResultType>>
    {
        const decoder = new TextDecoder();
        let stdoutText = "";
        let stderrText = "";

        const stdoutSpy = spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array): boolean =>
        {
            stdoutText += typeof chunk === "string" ? chunk : decoder.decode(chunk);

            return true;
        }) as typeof process.stdout.write);

        const stderrSpy = spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array): boolean =>
        {
            stderrText += typeof chunk === "string" ? chunk : decoder.decode(chunk);

            return true;
        }) as typeof process.stderr.write);

        try
        {
            const result = await work();

            return { result: result, stdout: stdoutText, stderr: stderrText };
        }
        finally
        {
            stdoutSpy.mockRestore();
            stderrSpy.mockRestore();
        }
    }
}
