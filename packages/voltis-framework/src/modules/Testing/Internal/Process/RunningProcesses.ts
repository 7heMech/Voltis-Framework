import { basename } from "node:path";

/** A process the operating system lists, with the command line it was started with. */
export type ListedProcess = {
    readonly pid: number;
    readonly commandLine: string;
};

/**
 * What the operating system says about the processes a process suite
 * started, or expects to be gone: whether one is still running, which
 * are running from a composed app root, and the command line one was
 * started with. Process suites assert through it that a stop left
 * nothing behind and that a supervisor started its workers with the
 * entry and options it was given.
 *
 * Listings come from `ps`, whose `-A`, `-ww`, `-p` and `-o` options mean
 * the same on macOS and on Linux, so a suite asks the same question on a
 * developer's machine and in the Ubuntu container the gate also runs in.
 * `-ww` is passed every time: without it, `ps` on Linux cuts every line
 * to the width the `COLUMNS` variable names, even when it writes to a
 * pipe, and a cut command line would hide the path a match looks for.
 */
export class RunningProcesses
{
    public static readonly displayName: string = "RunningProcesses";

    /**
     * Whether the process `pid` is still running, asked of the operating
     * system with signal 0, which delivers nothing. A process the runner
     * may not signal (EPERM) exists, so it counts as running. A pid that
     * is not a positive safe integer is refused: signal 0 sent to pid 0,
     * or to a negative pid, asks about a process group, the test runner's
     * own for 0, which is always running.
     */
    public static isRunning(pid: number): boolean
    {
        RunningProcesses.requirePlausiblePid(pid);

        try
        {
            process.kill(pid, 0);

            return true;
        }
        catch (signalError)
        {
            const errorCode = (signalError as NodeJS.ErrnoException).code;

            if (errorCode === "ESRCH")
            {
                return false;
            }

            if (errorCode === "EPERM")
            {
                return true;
            }

            throw signalError;
        }
    }

    /**
     * Every running process whose command line names a path inside
     * `applicationRoot`, such as a supervisor or a worker started with
     * its entry's absolute path, as `ps` lists them. A process started
     * with a path relative to the root, as `bun main.ts` run from inside
     * it is, names no path inside it, so it is not listed.
     *
     * The root is matched by its directory name rather than its whole
     * path, since one directory can be named by more than one path
     * (`/var/folders/…` and `/private/var/folders/…` on macOS), and the
     * name of a composed root is unique to it: it is made by `mkdtemp`.
     */
    public static startedFrom(applicationRoot: string): readonly ListedProcess[]
    {
        const rootName = RunningProcesses.escapeForPattern(basename(applicationRoot));
        const rootSegmentPattern = new RegExp(`(?:^|/)${rootName}(?:/|\\s|$)`, "u");
        const listing = RunningProcesses.runPs(["-A", "-ww", "-o", "pid=,args="], "list every process");

        return listing
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.length > 0)
            .map((line) => RunningProcesses.parseListingLine(line))
            .filter((listedProcess) => rootSegmentPattern.test(listedProcess.commandLine));
    }

    /**
     * The command line the operating system holds for the running process
     * `pid`, its program first, unshortened. Fails when no process `pid`
     * is running, so a case never reads an empty command line as one.
     */
    public static commandLineOf(pid: number): string
    {
        RunningProcesses.requirePlausiblePid(pid);

        const commandLine = RunningProcesses
            .runPs(["-ww", "-o", "args=", "-p", String(pid)], `read the command line of pid ${pid}`)
            .trim();

        if (commandLine === "")
        {
            throw new Error(`No process with pid ${pid} is running, so it has no command line.`);
        }

        return commandLine;
    }

    /**
     * The words of {@link commandLineOf}, split on whitespace: its program,
     * then each argument. An argument holding a space is split too, which
     * the paths and options a suite starts processes with never hold.
     */
    public static commandWordsOf(pid: number): readonly string[]
    {
        return RunningProcesses.commandLineOf(pid).split(/\s+/u);
    }

    private static requirePlausiblePid(pid: number): void
    {
        if (Number.isSafeInteger(pid) === false || pid <= 0)
        {
            throw new Error(`RunningProcesses asks only about one process, by a positive whole pid; got ${pid}.`);
        }
    }

    /**
     * Runs `ps` with `psArguments` and answers what it wrote to stdout.
     * `ps` exits 1 when `-p` names no running process, which is an answer,
     * not a failure; any other exit fails, naming what `ps` wrote.
     */
    private static runPs(psArguments: readonly string[], purpose: string): string
    {
        const listing = Bun.spawnSync(["ps", ...psArguments], { stdout: "pipe", stderr: "pipe" });
        const standardOutput = listing.stdout.toString();
        const isEmptyAnswer = listing.exitCode === 1 && standardOutput.trim() === "";

        if (listing.exitCode !== 0 && isEmptyAnswer === false)
        {
            throw new Error(
                `Could not ${purpose}: 'ps ${psArguments.join(" ")}' exited with ${listing.exitCode}.\n` +
                `stderr:\n${listing.stderr.toString()}`
            );
        }

        return standardOutput;
    }

    /** One trimmed `pid args` line of a listing, its pid then its command line. */
    private static parseListingLine(line: string): ListedProcess
    {
        const [pidText = "", ...commandWords] = line.split(/\s+/u);

        return { pid: Number(pidText), commandLine: commandWords.join(" ") };
    }

    /**
     * `text` with every character a regular expression gives a meaning
     * to escaped, so it matches only itself.
     */
    private static escapeForPattern(text: string): string
    {
        return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    }
}
