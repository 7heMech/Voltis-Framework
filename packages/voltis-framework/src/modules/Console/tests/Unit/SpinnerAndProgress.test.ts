import { describe, expect, test } from "bun:test";

import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo, type ConsoleIoStreams } from "@voltis/modules/Console/Io/ConsoleIo";
import { ProgressBar, type ProgressFallbackWriters } from "@voltis/modules/Console/Io/ProgressBar";
import { Spinner, type SpinnerFallbackWriters } from "@voltis/modules/Console/Io/Spinner";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";

/**
 * The plain-line degradation paths of `Spinner` and `ProgressBar` —
 * what a CI pipe, `--no-ansi` run, or externalised production bundle
 * sees instead of an animation. Live `ora` animation is TTY-bound and
 * deliberately not exercised here; `decorated: false` and non-TTY
 * `ConsoleIo` preferences drive every case through the fallback
 * writers.
 */

class WorkProbeError extends Error
{
    public static readonly displayName: string = "WorkProbeError";

    public constructor(message: string)
    {
        super(message);
        this.name = "WorkProbeError";
    }
}

type SpinnerEvent = {
    readonly kind: "start" | "succeed" | "fail" | "warning";
    readonly text: string;
};

type SpinnerWriterLog = {
    readonly writers: SpinnerFallbackWriters;
    readonly events: SpinnerEvent[];
};

function createSpinnerWriterLog(): SpinnerWriterLog
{
    const events: SpinnerEvent[] = [];

    const writers: SpinnerFallbackWriters = {
        writeStart: (text) => { events.push({ kind: "start", text: text }); },
        writeSucceed: (text) => { events.push({ kind: "succeed", text: text }); },
        writeFail: (text) => { events.push({ kind: "fail", text: text }); },
        writeWarning: (text) => { events.push({ kind: "warning", text: text }); },
    };

    return { writers: writers, events: events };
}

type ProgressEvent = {
    readonly kind: "start" | "finish" | "warning";
    readonly text: string;
};

type ProgressWriterLog = {
    readonly writers: ProgressFallbackWriters;
    readonly events: ProgressEvent[];
};

function createProgressWriterLog(): ProgressWriterLog
{
    const events: ProgressEvent[] = [];

    const writers: ProgressFallbackWriters = {
        writeStart: (text) => { events.push({ kind: "start", text: text }); },
        writeFinish: (text) => { events.push({ kind: "finish", text: text }); },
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

function createIo(verbosity: Verbosity, ansiMode: AnsiMode, streams: ConsoleIoStreams): ConsoleIo
{
    return new ConsoleIo({ verbosity: verbosity, interactive: false, ansiMode: ansiMode }, streams);
}

describe("Spinner — plain-line mode (decorated: false)", () => {
    test("start announces the work as a single ellipsis line", async () => {
        const log = createSpinnerWriterLog();

        await Spinner.start("Loading routes", false, log.writers);

        expect(log.events).toEqual([{ kind: "start", text: "Loading routes..." }]);
    });

    test("succeed with no argument reports the current text", async () => {
        const log = createSpinnerWriterLog();
        const spinner = await Spinner.start("Loading", false, log.writers);

        spinner.succeed();

        expect(log.events).toEqual([
            { kind: "start", text: "Loading..." },
            { kind: "succeed", text: "Loading" },
        ]);
    });

    test("update replaces the text that later outcomes report", async () => {
        const log = createSpinnerWriterLog();
        const spinner = await Spinner.start("Step 1", false, log.writers);

        spinner.update("Step 2");
        spinner.succeed();

        expect(log.events[1]).toEqual({ kind: "succeed", text: "Step 2" });
    });

    test("succeed with an explicit message reports that message instead", async () => {
        const log = createSpinnerWriterLog();
        const spinner = await Spinner.start("Loading", false, log.writers);

        spinner.succeed("All done");

        expect(log.events[1]).toEqual({ kind: "succeed", text: "All done" });
    });

    test("fail with no argument reports the current text through the failure writer", async () => {
        const log = createSpinnerWriterLog();
        const spinner = await Spinner.start("Connecting", false, log.writers);

        spinner.fail();

        expect(log.events[1]).toEqual({ kind: "fail", text: "Connecting" });
    });

    test("stop emits nothing — a plain-mode spinner has no animation to clear", async () => {
        const log = createSpinnerWriterLog();
        const spinner = await Spinner.start("Working", false, log.writers);

        spinner.stop();

        expect(log.events).toEqual([{ kind: "start", text: "Working..." }]);
    });
});

describe("ProgressBar — plain-line mode (decorated: false)", () => {
    test("start writes a zero-progress line and finish writes the completed pair", async () => {
        const log = createProgressWriterLog();
        const progress = await ProgressBar.start(3, "Sync", false, log.writers);

        progress.finish();

        expect(log.events).toEqual([
            { kind: "start", text: "Sync (0/3)" },
            { kind: "finish", text: "Sync (3/3)" },
        ]);
    });

    test("advance and update emit nothing between start and finish — CI logs get exactly two lines", async () => {
        const log = createProgressWriterLog();
        const progress = await ProgressBar.start(5, "Copy", false, log.writers);

        progress.advance();
        progress.advance(2);
        progress.update(4);

        expect(log.events).toEqual([{ kind: "start", text: "Copy (0/5)" }]);

        progress.finish();

        expect(log.events).toHaveLength(2);
    });

    test("a zero-total bar renders a (0/0) pair without dividing by zero", async () => {
        const log = createProgressWriterLog();
        const progress = await ProgressBar.start(0, "Empty", false, log.writers);

        progress.finish();

        expect(log.events).toEqual([
            { kind: "start", text: "Empty (0/0)" },
            { kind: "finish", text: "Empty (0/0)" },
        ]);
    });
});

describe("ConsoleIo — spinner and progress degradation", () => {
    test("a non-TTY ansi-never io renders the spinner as plain start and outcome lines with no escapes", async () => {
        const captured = createCapturedStreams();
        const io = createIo(Verbosity.Normal, AnsiMode.Never, captured.streams);

        const spinner = await io.spinner("Loading");
        spinner.succeed();

        // Ansi disabled: no colour codes and no success glyph prefix.
        expect(captured.stdout()).toBe("Loading...\nLoading\n");
        expect(captured.stdout()).not.toContain("\x1B[");
        expect(captured.stderr()).toBe("");
    });

    test("ansi-always on a non-TTY stream still degrades to lines — decoration is gated on the TTY, not just ansi", async () => {
        const captured = createCapturedStreams();
        const io = createIo(Verbosity.Normal, AnsiMode.Always, captured.streams);

        const spinner = await io.spinner("Loading");
        spinner.succeed();

        // Two discrete lines (no ora animation frames), but styled ones:
        // the success line carries the glyph and colour escapes.
        expect(captured.stdout()).toContain("Loading...\n");
        expect(captured.stdout()).toContain("✔");
        expect(captured.stdout()).toContain("\x1B[");
    });

    test("a spinner failure routes through the error verb onto stderr", async () => {
        const captured = createCapturedStreams();
        const io = createIo(Verbosity.Normal, AnsiMode.Never, captured.streams);

        const spinner = await io.spinner("Connecting");
        spinner.fail();

        expect(captured.stdout()).toBe("Connecting...\n");
        expect(captured.stderr()).toBe("Connecting\n");
    });

    test("spin resolves the work's value and reports success around it", async () => {
        const captured = createCapturedStreams();
        const io = createIo(Verbosity.Normal, AnsiMode.Never, captured.streams);

        const result = await io.spin("Building", async () => 42);

        expect(result).toBe(42);
        expect(captured.stdout()).toBe("Building...\nBuilding\n");
    });

    test("spin rethrows the work's original error after reporting failure", async () => {
        const captured = createCapturedStreams();
        const io = createIo(Verbosity.Normal, AnsiMode.Never, captured.streams);
        const failure = new WorkProbeError("compile failed");
        let caught: unknown = null;

        try
        {
            await io.spin("Building", async () => {
                throw failure;
            });
        }
        catch (error)
        {
            caught = error;
        }

        expect(caught).toBe(failure);
        expect(captured.stderr()).toBe("Building\n");
    });

    test("a quiet io suppresses spinner start and success lines but still surfaces failure on stderr", async () => {
        const captured = createCapturedStreams();
        const io = createIo(Verbosity.Quiet, AnsiMode.Never, captured.streams);

        const succeedingSpinner = await io.spinner("Silent work");
        succeedingSpinner.succeed();

        expect(captured.stdout()).toBe("");
        expect(captured.stderr()).toBe("");

        const failingSpinner = await io.spinner("Broken work");
        failingSpinner.fail();

        expect(captured.stdout()).toBe("");
        expect(captured.stderr()).toBe("Broken work\n");
    });

    test("a non-TTY progress bar degrades to a start line and a success finish line", async () => {
        const captured = createCapturedStreams();
        const io = createIo(Verbosity.Normal, AnsiMode.Never, captured.streams);

        const progress = await io.progress(3, { label: "Migrating" });
        progress.advance();
        progress.finish();

        expect(captured.stdout()).toBe("Migrating (0/3)\nMigrating (3/3)\n");
    });

    test("progress without a label falls back to the default \"Progress\" label", async () => {
        const captured = createCapturedStreams();
        const io = createIo(Verbosity.Normal, AnsiMode.Never, captured.streams);

        const progress = await io.progress(2);
        progress.finish();

        expect(captured.stdout()).toBe("Progress (0/2)\nProgress (2/2)\n");
    });
});
