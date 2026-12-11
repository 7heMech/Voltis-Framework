import { describe, expect, test } from "bun:test";

import { AnsiMode } from "#voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "#voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "#voltis/modules/Console/Io/Verbosity";
import { LaunchFailureRenderer } from "#voltis/modules/Console/ServerControl/LaunchFailureRenderer";
import { ExitCode } from "#voltis/modules/Console/Types/ExitCode";
import { CapturedConsoleStreams } from "#voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";

/**
 * `LaunchFailureRenderer` renders the parts of a failed detached start
 * that `server:start` and `queue:start` share: a missing entry file, and
 * the child's captured output. `LaunchReportRenderer.test.ts` already
 * pins, through the server's renderer, the two entry-missing wordings and
 * the build hint, the tail's header, its line-by-line split, a stripped
 * ESC escape sequence and the empty-tail case. This file pins what the class owns
 * beyond that: the attempted path is sanitised in both wordings, every
 * kind of control character in a tail line is stripped, the lines keep
 * their order, and a failure is never silenced by `--quiet`.
 *
 * Everything renders to captured, non-TTY streams with ANSI off, so the
 * assertions read the exact text an operator piping the command sees.
 */

const ESCAPE = String.fromCodePoint(0x1B);
const BELL = String.fromCodePoint(0x07);
const CARRIAGE_RETURN = String.fromCodePoint(0x0D);
const TAB = String.fromCodePoint(0x09);
const CONTROL_SEQUENCE_INTRODUCER = String.fromCodePoint(0x9B);
const LONE_HIGH_SURROGATE = String.fromCharCode(0xD800);

const CAPTURE_PATH = "/srv/app/storage/logs/queue-console.log";

/** Every C0 and C1 control character the sanitiser strips, newline aside. */
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/;

type RendererHarness = {
    readonly renderer: LaunchFailureRenderer;
    readonly stdout: () => string;
    readonly stderr: () => string;
    readonly stderrLines: () => string[];
};

function createRendererHarness(verbosity: Verbosity = Verbosity.Normal): RendererHarness
{
    const captured = CapturedConsoleStreams.create();
    const io = new ConsoleIo({ verbosity: verbosity, interactive: false, ansiMode: AnsiMode.Never }, captured.streams);

    return {
        renderer: new LaunchFailureRenderer(io),
        stdout: () => captured.stdout(),
        stderr: () => captured.stderr(),
        stderrLines: () => captured.stderr().split("\n"),
    };
}

describe("LaunchFailureRenderer.renderEntryMissing — the attempted path is sanitised at the echo", () =>
{
    // An `--entry` path comes from the operator's argv, and a recorded one
    // from a status file another process wrote: both are outside the
    // process, so neither may reach the terminal with its control bytes.
    const hostilePath = `/srv/app/${ESCAPE}]0;retitled${BELL}main${CARRIAGE_RETURN}.ts`;

    test("the source-entry wording strips the escape, the bell and the carriage return, and keeps the printable remainder", () =>
    {
        const harness = createRendererHarness();

        const exitCode = harness.renderer.renderEntryMissing(hostilePath, false);

        expect(exitCode).toBe(ExitCode.Failure);
        expect(harness.stderr()).toContain("Entry file not found at '/srv/app/]0;retitledmain.ts'.");
        expect(CONTROL_CHARACTER_PATTERN.test(harness.stderr())).toBe(false);
    });

    test("the compiled-bundle wording strips them too, since --dist and --entry reach the same echo", () =>
    {
        const harness = createRendererHarness();

        const exitCode = harness.renderer.renderEntryMissing(hostilePath, true);

        expect(exitCode).toBe(ExitCode.Failure);
        expect(harness.stderr()).toContain("The compiled bundle was not found at '/srv/app/]0;retitledmain.ts'.");
        expect(CONTROL_CHARACTER_PATTERN.test(harness.stderr())).toBe(false);
    });

    test("under --quiet the missing-entry error still reaches stderr, so a failed start is never silent", () =>
    {
        const harness = createRendererHarness(Verbosity.Quiet);

        expect(harness.renderer.renderEntryMissing("/srv/app/main.ts", false)).toBe(ExitCode.Failure);
        expect(harness.stderr()).toContain("Entry file not found at '/srv/app/main.ts'.");
    });

    test("under --quiet the compiled-bundle error still reaches stderr too", () =>
    {
        const harness = createRendererHarness(Verbosity.Quiet);

        expect(harness.renderer.renderEntryMissing("/srv/app/dist/main.compiled.js", true)).toBe(ExitCode.Failure);
        expect(harness.stderr()).toContain("The compiled bundle was not found at '/srv/app/dist/main.compiled.js'.");
    });
});

describe("LaunchFailureRenderer.renderCaptureTail — the child's output, line by line", () =>
{
    test("the tail's lines follow the header in the order the child wrote them, each on a line of its own", () =>
    {
        const harness = createRendererHarness();

        harness.renderer.renderCaptureTail("booting\nloading config\nFATAL: APP_KEY is missing", CAPTURE_PATH);

        expect(harness.stderrLines()).toEqual(["Child output:", "booting", "loading config", "FATAL: APP_KEY is missing", ""]);
    });

    test("a carriage return inside a line is stripped, so a child cannot overwrite a line it printed with another", () =>
    {
        const harness = createRendererHarness();

        // A CR returns the cursor to the start of the line: raw, the
        // second half would print over the first and hide it.
        harness.renderer.renderCaptureTail(`FATAL: boot failed${CARRIAGE_RETURN}all good`, CAPTURE_PATH);

        expect(harness.stderrLines()).toContain("FATAL: boot failedall good");
        expect(harness.stderr()).not.toContain(CARRIAGE_RETURN);
    });

    test("a Windows line ending leaves no carriage return at the end of the line", () =>
    {
        const harness = createRendererHarness();

        harness.renderer.renderCaptureTail(`first${CARRIAGE_RETURN}\nsecond`, CAPTURE_PATH);

        expect(harness.stderrLines()).toEqual(["Child output:", "first", "second", ""]);
    });

    test("a C1 control sequence introducer, a bell and a tab are stripped as an ESC is, since each is a control character a terminal acts on", () =>
    {
        const harness = createRendererHarness();

        harness.renderer.renderCaptureTail(`${CONTROL_SEQUENCE_INTRODUCER}31mred${BELL} and${TAB}tabbed`, CAPTURE_PATH);

        expect(harness.stderrLines()).toContain("31mred andtabbed");
        expect(CONTROL_CHARACTER_PATTERN.test(harness.stderr())).toBe(false);
    });

    test("a line made only of control characters renders as an empty line rather than joining its neighbours", () =>
    {
        const harness = createRendererHarness();

        harness.renderer.renderCaptureTail(`before\n${ESCAPE}[2K${ESCAPE}[1A\nafter`, CAPTURE_PATH);

        expect(harness.stderrLines()).toEqual(["Child output:", "before", "[2K[1A", "after", ""]);
    });

    test("printable text the sanitiser does not own, an emoji and a lone surrogate, passes through unchanged", () =>
    {
        const harness = createRendererHarness();

        harness.renderer.renderCaptureTail(`worker \u{1F642} ${LONE_HIGH_SURROGATE}`, CAPTURE_PATH);

        expect(harness.stderrLines()).toContain(`worker \u{1F642} ${LONE_HIGH_SURROGATE}`);
    });

    test("under --quiet the header and every tail line still reach stderr, since the child's output is the failure's evidence", () =>
    {
        const harness = createRendererHarness(Verbosity.Quiet);

        harness.renderer.renderCaptureTail("first\nsecond", CAPTURE_PATH);

        expect(harness.stderrLines()).toEqual(["Child output:", "first", "second", ""]);
    });

    test("the pointer to the full capture goes to stdout, after the tail, naming the path it was given", () =>
    {
        const harness = createRendererHarness();

        harness.renderer.renderCaptureTail("only line", CAPTURE_PATH);

        expect(harness.stdout()).toBe(`Full output: ${CAPTURE_PATH}\n`);
    });

    test("regression: a capture path holding control characters is written with them removed, as the attempted path is", () =>
    {
        // The path comes from the directory the command runs in, which the
        // terminal must not take instructions from; it was written raw.
        const harness = createRendererHarness();

        harness.renderer.renderCaptureTail("only line", "/srv/app\x1b]0;owned\x07\x1b[2J/storage/logs/queue-console.log");

        expect(harness.stdout()).toBe("Full output: /srv/app]0;owned[2J/storage/logs/queue-console.log\n");
    });
});
