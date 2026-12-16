import type { SubprocessExit } from "#voltis/modules/Testing/Internal/Process/SubprocessApp";

/**
 * One more text a failed {@link SubprocessRun.expectExitCode} shows below
 * the run's two streams, such as a log file the process wrote to instead
 * of its console. It is read only when the assertion fails.
 */
export type SubprocessRunDiagnostic = {
    /** The heading the text is shown under, as `queue capture log`. */
    readonly label: string;

    readonly read: () => string;
};

export type ExitCodeExpectationOptions = {
    /** The texts shown after stdout and stderr when the exit code is not the one expected. */
    readonly alsoShow?: readonly SubprocessRunDiagnostic[];
};

/** What one finished run of a fixture's process recorded. */
export type SubprocessRunRecord = {
    readonly pid: number;
    readonly exit: SubprocessExit;
    readonly standardOutput: string;
    readonly standardError: string;
    readonly elapsedMs: number;
};

/**
 * A fixture's process that has run to its exit: how it ended, everything
 * it wrote to each stream, its pid and how long it ran, from just before
 * it was spawned until it had exited and its output had drained.
 * `SubprocessApp.runToExit()` spawns a command and hands one back, and
 * `waitForFinishedRun()` hands one back for a process a case started
 * itself, such as a worker it waited to see taking jobs.
 *
 * Its assertion, {@link expectExitCode}, is the one every process suite
 * makes about a command it ran: that the process chose the exit code
 * itself, with no signal ending it, and when it did not, the failure
 * shows the end of what it wrote, so a case that fails in a spawned
 * process is read from the test's own output.
 */
export class SubprocessRun
{
    public static readonly displayName: string = "SubprocessRun";

    /**
     * How much of the end of each text a failed exit-code assertion
     * shows: enough for a stack trace and the lines before it, without
     * burying the test's own failure under a long run's whole output.
     */
    public static readonly FAILURE_TAIL_CHARACTERS: number = 3_000;

    public readonly pid: number;
    public readonly exit: SubprocessExit;
    public readonly standardOutput: string;
    public readonly standardError: string;
    public readonly elapsedMs: number;

    public constructor(record: SubprocessRunRecord)
    {
        this.pid = record.pid;
        this.exit = record.exit;
        this.standardOutput = record.standardOutput;
        this.standardError = record.standardError;
        this.elapsedMs = record.elapsedMs;
    }

    /**
     * Everything the process wrote to both streams, as an operator reads
     * it on a terminal: stdout, a newline, then stderr.
     */
    public get terminalText(): string
    {
        return `${this.standardOutput}\n${this.standardError}`;
    }

    /**
     * Fails, showing the end of each stream and of every text
     * `options.alsoShow` names, unless the process exited with
     * `exitCode` of its own accord: an exit a signal caused fails even
     * when the code matches, since the process never chose it.
     */
    public expectExitCode(exitCode: number, options: ExitCodeExpectationOptions = {}): void
    {
        if (this.exit.exitCode === exitCode && this.exit.signalCode === null)
        {
            return;
        }

        const diagnosticSections = (options.alsoShow ?? []).map((diagnostic) =>
        {
            return `\n${diagnostic.label}:\n${SubprocessRun.tailOf(diagnostic.read())}`;
        });

        throw new Error(
            `Expected exit code ${exitCode}, got ${Bun.inspect(this.exit)}.\n` +
            `stdout:\n${SubprocessRun.tailOf(this.standardOutput)}\n` +
            `stderr:\n${SubprocessRun.tailOf(this.standardError)}` +
            diagnosticSections.join("")
        );
    }

    private static tailOf(text: string): string
    {
        return text.slice(-SubprocessRun.FAILURE_TAIL_CHARACTERS);
    }
}
