import { describe, expect, test } from "bun:test";

import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo, type ConsoleIoStreams } from "@voltis/modules/Console/Io/ConsoleIo";
import { TaskList, TaskListRenderMode, type TaskListFallbackWriters } from "@voltis/modules/Console/Io/TaskList";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";

/**
 * Multi-step orchestration behind `io.tasks()`.
 *
 * Silent mode must bypass listr2 entirely and run the sequential
 * fallback loop; Simple mode runs through listr2's line renderer.
 * In both, tasks execute strictly in declaration order and the first
 * failure propagates unchanged and halts the sequence.
 *
 * Decorated (animated) rendering needs a real TTY and is deliberately
 * not exercised here — only the mode-selection logic and the
 * non-animated paths are unit-testable.
 */

class TaskProbeError extends Error
{
    public static readonly displayName: string = "TaskProbeError";

    public constructor(message: string)
    {
        super(message);
        this.name = "TaskProbeError";
    }
}

type WriterEvent = {
    readonly kind: "step" | "succeed" | "fail" | "skip" | "warning";
    readonly text: string;
};

type WriterLog = {
    readonly writers: TaskListFallbackWriters;
    readonly events: WriterEvent[];
};

function createWriterLog(): WriterLog
{
    const events: WriterEvent[] = [];

    const writers: TaskListFallbackWriters = {
        writeStep: (title) => { events.push({ kind: "step", text: title }); },
        writeSucceed: (title) => { events.push({ kind: "succeed", text: title }); },
        writeFail: (title) => { events.push({ kind: "fail", text: title }); },
        writeSkip: (title, reason) => { events.push({ kind: "skip", text: `${title}|${reason}` }); },
        writeWarning: (text) => { events.push({ kind: "warning", text: text }); },
    };

    return { writers: writers, events: events };
}

type CapturedStreams = {
    readonly streams: ConsoleIoStreams;
    readonly stdout: () => string;
    readonly stderr: () => string;
};

function createCapturedStreams(): CapturedStreams
{
    let stdoutText = "";
    let stderrText = "";

    const stdoutStream = {
        isTTY: false,
        write: function (chunk: string): boolean
        {
            stdoutText += chunk;

            return true;
        },
    } as unknown as NodeJS.WriteStream;

    const stderrStream = {
        isTTY: false,
        write: function (chunk: string): boolean
        {
            stderrText += chunk;

            return true;
        },
    } as unknown as NodeJS.WriteStream;

    return {
        streams: { stdout: stdoutStream, stderr: stderrStream },
        stdout: () => stdoutText,
        stderr: () => stderrText,
    };
}

/**
 * listr2's renderers write to the real process streams, not to the
 * `ConsoleIoStreams` fakes — so Simple-mode output is only observable
 * by intercepting `process.stdout` / `process.stderr` for the duration
 * of the run. Always restore in `finally`; assert only after restoring.
 */
type ProcessStreamCapture = {
    readonly stdout: () => string;
    readonly stderr: () => string;
    readonly restore: () => void;
};

function captureProcessStreams(): ProcessStreamCapture
{
    const originalStdoutWrite = process.stdout.write;
    const originalStderrWrite = process.stderr.write;
    let stdoutText = "";
    let stderrText = "";

    process.stdout.write = ((chunk: string | Uint8Array): boolean => {
        stdoutText += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);

        return true;
    }) as typeof process.stdout.write;

    process.stderr.write = ((chunk: string | Uint8Array): boolean => {
        stderrText += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);

        return true;
    }) as typeof process.stderr.write;

    return {
        stdout: () => stdoutText,
        stderr: () => stderrText,
        restore: () => {
            process.stdout.write = originalStdoutWrite;
            process.stderr.write = originalStderrWrite;
        },
    };
}

function stripAnsi(value: string): string
{
    return value.replace(/\x1B\[[0-9;]*[a-zA-Z]/gu, "");
}

function createQuietIo(streams: ConsoleIoStreams): ConsoleIo
{
    return new ConsoleIo(
        { verbosity: Verbosity.Quiet, interactive: false, ansiMode: AnsiMode.Never },
        streams
    );
}

function createAnsiForcedNonTtyIo(streams: ConsoleIoStreams): ConsoleIo
{
    return new ConsoleIo(
        { verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Always },
        streams
    );
}

function createNormalNonTtyIo(streams: ConsoleIoStreams): ConsoleIo
{
    return new ConsoleIo(
        { verbosity: Verbosity.Normal, interactive: false, ansiMode: AnsiMode.Never },
        streams
    );
}

describe("TaskList", () => {
    describe("run — silent mode uses the sequential fallback loop", () => {
        test("tasks execute strictly in declaration order, each finishing before the next starts", async () => {
            const order: string[] = [];
            const log = createWriterLog();

            await TaskList.run(
                [
                    {
                        title: "one",
                        task: async () => {
                            order.push("one:start");
                            await Bun.sleep(10);
                            order.push("one:end");
                        },
                    },
                    {
                        title: "two",
                        task: async () => {
                            order.push("two:start");
                        },
                    },
                ],
                TaskListRenderMode.Silent,
                log.writers
            );

            expect(order).toEqual(["one:start", "one:end", "two:start"]);
        });

        test("the fallback writers narrate every step — proof that listr2 never handled the run", async () => {
            // The listr2 path never touches the fallback writers, so a
            // step/succeed narration is the observable signature of the
            // library-bypassing sequential loop.
            const log = createWriterLog();

            await TaskList.run(
                [
                    { title: "migrate", task: async () => {} },
                    { title: "seed", task: async () => {} },
                ],
                TaskListRenderMode.Silent,
                log.writers
            );

            expect(log.events).toEqual([
                { kind: "step", text: "migrate..." },
                { kind: "succeed", text: "migrate" },
                { kind: "step", text: "seed..." },
                { kind: "succeed", text: "seed" },
            ]);
        });

        test("a skip callback returning a string skips the task with that reason and continues", async () => {
            const order: string[] = [];
            const log = createWriterLog();

            await TaskList.run(
                [
                    {
                        title: "skipped-step",
                        task: async () => { order.push("skipped-step"); },
                        skip: () => "nothing to do",
                    },
                    {
                        title: "real-step",
                        task: async () => { order.push("real-step"); },
                    },
                ],
                TaskListRenderMode.Silent,
                log.writers
            );

            expect(order).toEqual(["real-step"]);
            expect(log.events).toEqual([
                { kind: "skip", text: "skipped-step|nothing to do" },
                { kind: "step", text: "real-step..." },
                { kind: "succeed", text: "real-step" },
            ]);
        });

        test("a skip callback returning false runs the task normally", async () => {
            const order: string[] = [];
            const log = createWriterLog();

            await TaskList.run(
                [
                    {
                        title: "conditional",
                        task: async () => { order.push("conditional"); },
                        skip: () => false,
                    },
                ],
                TaskListRenderMode.Silent,
                log.writers
            );

            expect(order).toEqual(["conditional"]);
            expect(log.events).toEqual([
                { kind: "step", text: "conditional..." },
                { kind: "succeed", text: "conditional" },
            ]);
        });

        test("the first failing task rethrows its original error and halts the sequence", async () => {
            const order: string[] = [];
            const log = createWriterLog();
            const failure = new TaskProbeError("boom");

            let caught: unknown = null;

            try
            {
                await TaskList.run(
                    [
                        { title: "first", task: async () => { order.push("first"); } },
                        {
                            title: "second",
                            task: async () => {
                                order.push("second");
                                throw failure;
                            },
                        },
                        { title: "third", task: async () => { order.push("third"); } },
                    ],
                    TaskListRenderMode.Silent,
                    log.writers
                );
            }
            catch (error)
            {
                caught = error;
            }

            // The exact thrown instance surfaces — no wrapping, no copy.
            expect(caught).toBe(failure);

            expect(order).toEqual(["first", "second"]);
            expect(log.events).toEqual([
                { kind: "step", text: "first..." },
                { kind: "succeed", text: "first" },
                { kind: "step", text: "second..." },
                { kind: "fail", text: "second" },
            ]);
        });

        test("an empty task list resolves without touching the writers", async () => {
            const log = createWriterLog();

            await TaskList.run([], TaskListRenderMode.Silent, log.writers);

            expect(log.events).toEqual([]);
        });
    });

    describe("run — simple mode renders through listr2's line renderer", () => {
        test("tasks run sequentially, the fallback writers stay untouched, and line output reaches stdout", async () => {
            const order: string[] = [];
            const log = createWriterLog();
            const capture = captureProcessStreams();

            try
            {
                await TaskList.run(
                    [
                        { title: "first", task: async () => { order.push("first"); } },
                        { title: "second", task: async () => { order.push("second"); } },
                    ],
                    TaskListRenderMode.Simple,
                    log.writers
                );
            }
            finally
            {
                capture.restore();
            }

            expect(order).toEqual(["first", "second"]);
            expect(log.events).toEqual([]);
            expect(stripAnsi(capture.stdout())).toContain("✔ first");
            expect(stripAnsi(capture.stdout())).toContain("✔ second");
        });

        test("a task failure propagates the original error, halts later tasks, and reports on stderr", async () => {
            const order: string[] = [];
            const log = createWriterLog();
            const failure = new TaskProbeError("boom");
            const capture = captureProcessStreams();
            let caught: unknown = null;

            try
            {
                await TaskList.run(
                    [
                        { title: "first", task: async () => { order.push("first"); } },
                        {
                            title: "second",
                            task: async () => {
                                order.push("second");
                                throw failure;
                            },
                        },
                        { title: "third", task: async () => { order.push("third"); } },
                    ],
                    TaskListRenderMode.Simple,
                    log.writers
                );
            }
            catch (error)
            {
                caught = error;
            }
            finally
            {
                capture.restore();
            }

            expect(caught).toBe(failure);
            expect(order).toEqual(["first", "second"]);
            expect(log.events).toEqual([]);
            expect(stripAnsi(capture.stderr())).toContain("[FAILED: boom]");
        });
    });

    describe("ConsoleIo.tasks — render-mode selection", () => {
        test("a quiet io selects silent mode: tasks run in order with no output on any stream", async () => {
            const order: string[] = [];
            const captured = createCapturedStreams();
            const io = createQuietIo(captured.streams);
            const capture = captureProcessStreams();

            try
            {
                await io.tasks([
                    { title: "one", task: async () => { order.push("one"); } },
                    { title: "two", task: async () => { order.push("two"); } },
                ]);
            }
            finally
            {
                capture.restore();
            }

            expect(order).toEqual(["one", "two"]);
            expect(captured.stdout()).toBe("");
            expect(captured.stderr()).toBe("");

            // Nothing on the real process streams either — listr2 was
            // bypassed entirely, not just muted.
            expect(capture.stdout()).toBe("");
            expect(capture.stderr()).toBe("");
        });

        test("a quiet io still surfaces a task failure on stderr — quiet silences noise, never failures", async () => {
            const captured = createCapturedStreams();
            const io = createQuietIo(captured.streams);
            const failure = new TaskProbeError("broken step");
            let caught: unknown = null;

            try
            {
                await io.tasks([
                    {
                        title: "deploy",
                        task: async () => {
                            throw failure;
                        },
                    },
                ]);
            }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBe(failure);
            expect(captured.stdout()).toBe("");
            expect(captured.stderr()).toContain("deploy");
        });

        test("an ANSI-off io selects plain mode: the io's own palette lines carry the run with zero escape codes", async () => {
            // Regression: listr2's renderers colour their output regardless
            // of the run's ANSI preference, so an ANSI-off run must bypass
            // the library entirely — previously `--no-ansi` task lists
            // leaked raw escape codes into pipes.
            const order: string[] = [];
            const captured = createCapturedStreams();
            const io = createNormalNonTtyIo(captured.streams);
            const capture = captureProcessStreams();

            try
            {
                await io.tasks([
                    { title: "compile", task: async () => { order.push("compile"); } },
                    { title: "publish", task: async () => {}, skip: () => "nothing to publish" },
                ]);
            }
            finally
            {
                capture.restore();
            }

            expect(order).toEqual(["compile"]);

            // The io's own streams carry the narration; listr2 (which
            // writes to the real process streams) was never engaged.
            expect(capture.stdout()).toBe("");
            expect(captured.stdout()).toContain("compile");
            expect(captured.stdout()).toContain("nothing to publish");
            expect(captured.stdout().includes("\u001B")).toBe(false);
            expect(captured.stderr().includes("\u001B")).toBe(false);
        });

        test("a forced-ANSI non-TTY io selects simple mode and renders through listr2", async () => {
            const order: string[] = [];
            const captured = createCapturedStreams();
            const io = createAnsiForcedNonTtyIo(captured.streams);
            const capture = captureProcessStreams();

            try
            {
                await io.tasks([
                    { title: "compile", task: async () => { order.push("compile"); } },
                ]);
            }
            finally
            {
                capture.restore();
            }

            expect(order).toEqual(["compile"]);

            // listr2's simple renderer owns the output (real process
            // streams), so the io's own streams stay empty — the fallback
            // writers were never engaged.
            expect(captured.stdout()).toBe("");
            expect(stripAnsi(capture.stdout())).toContain("✔ compile");
        });
    });
});
