import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { RunningProcesses } from "#voltis/modules/Testing/Internal/Process/RunningProcesses";

/**
 * What the process suites ask the operating system: whether a process is
 * still running, which processes are running from an app root, and what
 * command line one was started with. Each case starts real `bun`
 * processes running a script that idles, so `ps` and signal 0 answer
 * about processes whose pids and command lines the case knows; every
 * process a case starts is killed after it.
 */

/** A script that runs until it is killed. */
const IDLE_SCRIPT = "setInterval(() => {}, 1_000);\n";

/** The helper's own file, which a reader process started with an environment of its own imports. */
const RUNNING_PROCESSES_PATH = fileURLToPath(new URL("../../Internal/Process/RunningProcesses.ts", import.meta.url));

const startedProcesses: Bun.Subprocess[] = [];

let temporaryRoot: string;

/** Starts `bun <scriptPath> ...scriptArguments` from `workingDirectory`, killed after the case. */
function startIdleProcess(scriptPath: string, scriptArguments: readonly string[] = [], workingDirectory?: string): Bun.Subprocess
{
    const idleProcess = Bun.spawn([process.execPath, scriptPath, ...scriptArguments], {
        ...(workingDirectory === undefined ? {} : { cwd: workingDirectory }),
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
    });

    startedProcesses.push(idleProcess);

    return idleProcess;
}

/** A new directory under the file's temporary root, with the idle script in it. */
function rootWithIdleScript(directoryName: string): { readonly root: string; readonly scriptPath: string }
{
    const root = joinPath(temporaryRoot, directoryName);
    const scriptPath = joinPath(root, "idle.ts");

    mkdirSync(root, { recursive: true });
    writeFileSync(scriptPath, IDLE_SCRIPT, "utf-8");

    return { root: root, scriptPath: scriptPath };
}

/** Starts a process and kills it, handing back its pid once it is gone and reaped. */
async function pidOfExitedProcess(scriptPath: string): Promise<number>
{
    const idleProcess = startIdleProcess(scriptPath);

    idleProcess.kill("SIGKILL");
    await idleProcess.exited;

    return idleProcess.pid;
}

beforeAll(() =>
{
    temporaryRoot = realpathSync(mkdtempSync(joinPath(tmpdir(), "voltis-running-processes-")));
});

afterEach(async () =>
{
    for (const startedProcess of startedProcesses.splice(0))
    {
        startedProcess.kill("SIGKILL");
        await startedProcess.exited;
    }
});

afterAll(() =>
{
    rmSync(temporaryRoot, { recursive: true, force: true });
});

describe("RunningProcesses", () =>
{
    describe("isRunning()", () =>
    {
        test("is true for a process that is running, and false once it has exited and been reaped", async () =>
        {
            const { scriptPath } = rootWithIdleScript("is-running");
            const idleProcess = startIdleProcess(scriptPath);

            expect(RunningProcesses.isRunning(idleProcess.pid)).toBe(true);

            idleProcess.kill("SIGKILL");
            await idleProcess.exited;

            expect(RunningProcesses.isRunning(idleProcess.pid)).toBe(false);
        });

        test("is true for pid 1, which always runs: a runner that is not root may not signal it, and that still means it exists", () =>
        {
            expect(RunningProcesses.isRunning(1)).toBe(true);
        });

        test.each([
            ["0, which names the runner's own process group", 0],
            ["a negative pid, which names a process group", -1],
            ["a fraction", 1.5],
            ["NaN", Number.NaN],
            ["Infinity", Number.POSITIVE_INFINITY],
            ["a pid past the safe integers", 2 ** 53],
        ])("refuses %s, naming the pid, rather than asking about something other than one process", (_, pid) =>
        {
            const failure = FailureCapture.thrown(() => RunningProcesses.isRunning(pid), Error);

            expect(failure.message).toBe(`RunningProcesses asks only about one process, by a positive whole pid; got ${pid}.`);
        });
    });

    describe("startedFrom()", () =>
    {
        test("lists a process started with a path inside the root, with its pid and its command line", () =>
        {
            const { root, scriptPath } = rootWithIdleScript("started-from-listed");
            const idleProcess = startIdleProcess(scriptPath, ["--queue=documents"]);

            expect(RunningProcesses.startedFrom(root)).toEqual([
                { pid: idleProcess.pid, commandLine: `${process.execPath} ${scriptPath} --queue=documents` },
            ]);
        });

        test("lists a process that names the root itself, with no path below it, as an argument", () =>
        {
            const { root } = rootWithIdleScript("started-from-bare-root");
            const { scriptPath: otherScriptPath } = rootWithIdleScript("started-from-bare-root-script");
            const idleProcess = startIdleProcess(otherScriptPath, [root]);

            expect(RunningProcesses.startedFrom(root).map((listedProcess) => listedProcess.pid)).toEqual([idleProcess.pid]);
        });

        test("does not list a process from another directory whose name begins with the root's name", () =>
        {
            const { root } = rootWithIdleScript("shared-prefix");
            const { scriptPath: siblingScriptPath } = rootWithIdleScript("shared-prefix-sibling");

            startIdleProcess(siblingScriptPath);

            expect(RunningProcesses.startedFrom(root)).toEqual([]);
        });

        test("does not list a process started with a path relative to the root, which names no path inside it", () =>
        {
            const { root } = rootWithIdleScript("started-relative");

            startIdleProcess("idle.ts", [], root);

            expect(RunningProcesses.startedFrom(root)).toEqual([]);
        });

        test("lists nothing once the processes started from the root have exited", async () =>
        {
            const { root, scriptPath } = rootWithIdleScript("started-from-exited");
            const idleProcess = startIdleProcess(scriptPath);

            expect(RunningProcesses.startedFrom(root)).toHaveLength(1);

            idleProcess.kill("SIGKILL");
            await idleProcess.exited;

            expect(RunningProcesses.startedFrom(root)).toEqual([]);
        });

        test("matches a root whose name holds a character a regular expression gives a meaning to only as itself", () =>
        {
            const { root, scriptPath } = rootWithIdleScript("dotted.root+name");
            const { scriptPath: lookalikeScriptPath } = rootWithIdleScript("dottedXroot+name");
            const idleProcess = startIdleProcess(scriptPath);

            startIdleProcess(lookalikeScriptPath);

            expect(RunningProcesses.startedFrom(root).map((listedProcess) => listedProcess.pid)).toEqual([idleProcess.pid]);
        });
    });

    describe("commandLineOf() and commandWordsOf()", () =>
    {
        test("commandLineOf() is the whole command line, unshortened however long it is", () =>
        {
            const { scriptPath } = rootWithIdleScript("command-line");
            const longArgument = `--note=${"x".repeat(600)}`;
            const idleProcess = startIdleProcess(scriptPath, [longArgument, "--last"]);

            expect(RunningProcesses.commandLineOf(idleProcess.pid)).toBe(`${process.execPath} ${scriptPath} ${longArgument} --last`);
        });

        // procps cuts each line to COLUMNS even when its output is a pipe,
        // unless -ww is passed; ps on macOS ignores COLUMNS there. A child
        // process inherits the environment its runner started with, not one
        // changed since, so the helper is run in a reader process started
        // with a narrow COLUMNS, as a runner started from such a shell is.
        test("commandLineOf() and startedFrom() keep the whole command line in a runner whose environment names a narrow COLUMNS", () =>
        {
            const { root, scriptPath } = rootWithIdleScript("narrow-columns");
            const idleProcess = startIdleProcess(scriptPath, ["--after-the-fortieth-column"]);
            const readerScript =
                `const { RunningProcesses } = await import(${JSON.stringify(RUNNING_PROCESSES_PATH)});\n` +
                "console.log(JSON.stringify({\n" +
                "    commandLine: RunningProcesses.commandLineOf(Number(process.env.PROBED_PID)),\n" +
                "    startedFrom: RunningProcesses.startedFrom(process.env.PROBED_ROOT),\n" +
                "}));\n";
            const reader = Bun.spawnSync([process.execPath, "-e", readerScript], {
                env: { ...process.env, COLUMNS: "40", PROBED_PID: String(idleProcess.pid), PROBED_ROOT: root },
                stdout: "pipe",
                stderr: "pipe",
            });
            const wholeCommandLine = `${process.execPath} ${scriptPath} --after-the-fortieth-column`;

            expect(reader.stderr.toString()).toBe("");
            expect(JSON.parse(reader.stdout.toString())).toEqual({
                commandLine: wholeCommandLine,
                startedFrom: [{ pid: idleProcess.pid, commandLine: wholeCommandLine }],
            });
        });

        test("commandWordsOf() is the command line's words, its program first", () =>
        {
            const { scriptPath } = rootWithIdleScript("command-words");
            const idleProcess = startIdleProcess(scriptPath, ["queue:work", "--connection=database"]);

            expect(RunningProcesses.commandWordsOf(idleProcess.pid)).toEqual([
                process.execPath,
                scriptPath,
                "queue:work",
                "--connection=database",
            ]);
        });

        test("commandLineOf() fails for a pid no process has any more, rather than answer an empty command line", async () =>
        {
            const { scriptPath } = rootWithIdleScript("command-line-gone");
            const exitedPid = await pidOfExitedProcess(scriptPath);
            const failure = FailureCapture.thrown(() => RunningProcesses.commandLineOf(exitedPid), Error);

            expect(failure.message).toBe(`No process with pid ${exitedPid} is running, so it has no command line.`);
        });

        test("commandWordsOf() fails the same way, since it reads the command line", async () =>
        {
            const { scriptPath } = rootWithIdleScript("command-words-gone");
            const exitedPid = await pidOfExitedProcess(scriptPath);

            expect(() => RunningProcesses.commandWordsOf(exitedPid)).toThrow(`No process with pid ${exitedPid} is running`);
        });

        test("both refuse a pid that is not a positive whole number", () =>
        {
            expect(() => RunningProcesses.commandLineOf(0)).toThrow("by a positive whole pid; got 0.");
            expect(() => RunningProcesses.commandWordsOf(-4)).toThrow("by a positive whole pid; got -4.");
        });
    });
});
