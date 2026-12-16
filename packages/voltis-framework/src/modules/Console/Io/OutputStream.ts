import { Verbosity } from "#voltis/modules/Console/Io/Verbosity";

/**
 * The single write funnel for console output. Owns the two streams and
 * the verbosity gate:
 *
 * - stdout lines emit only when the active verbosity meets the line's
 *   minimum (quiet, at `-1`, therefore suppresses all of them);
 * - stderr lines respect quiet by default, but `ignoreQuiet` lets
 *   `error` / `alert` through unconditionally — `--quiet` silences
 *   noise, never failures.
 */
export class OutputStream
{
    public static readonly displayName: string = "OutputStream";

    private readonly verbosity: Verbosity;
    private readonly stdout: NodeJS.WriteStream;
    private readonly stderr: NodeJS.WriteStream;

    public constructor(verbosity: Verbosity, stdout: NodeJS.WriteStream, stderr: NodeJS.WriteStream)
    {
        this.verbosity = verbosity;
        this.stdout = stdout;
        this.stderr = stderr;
    }

    public toStdout(text: string, minimumVerbosity: Verbosity = Verbosity.Normal): void
    {
        if (this.verbosity < minimumVerbosity)
        {
            return;
        }

        this.stdout.write(`${text}\n`);
    }

    public toStderr(text: string, options?: { readonly ignoreQuiet?: boolean }): void
    {
        if (options?.ignoreQuiet !== true && this.verbosity < Verbosity.Normal)
        {
            return;
        }

        this.stderr.write(`${text}\n`);
    }

    public isStdoutInteractiveTerminal(): boolean
    {
        return this.stdout.isTTY === true;
    }
}
