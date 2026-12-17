import { describe, expect, test } from "bun:test";

import { AnsiMode } from "#voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo } from "#voltis/modules/Console/Io/ConsoleIo";
import type { OutputPreferences } from "#voltis/modules/Console/Io/OutputPreferences";
import { StylePalette } from "#voltis/modules/Console/Io/StylePalette";
import { Verbosity } from "#voltis/modules/Console/Io/Verbosity";
import { CapturedConsoleStreams } from "#voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";

/**
 * ConsoleIo write-side coverage: the synchronous write verbs, their
 * stream targeting (noise on stdout, warnings/failures on stderr),
 * verbosity and quiet gating, ANSI resolution at construction, the
 * state getters, and the terminal width a box is kept within. The async lazy-library surface (prompts, spinners,
 * progress, tasks, banner) is intentionally out of scope here.
 */
const ANSI_ESCAPE = String.fromCharCode(0x1b);

const BLUE_OPEN = `${ANSI_ESCAPE}[34m`;
const GREEN_OPEN = `${ANSI_ESCAPE}[32m`;
const YELLOW_OPEN = `${ANSI_ESCAPE}[33m`;
const RED_OPEN = `${ANSI_ESCAPE}[31m`;
const BG_RED_OPEN = `${ANSI_ESCAPE}[41m`;
const WHITE_OPEN = `${ANSI_ESCAPE}[37m`;
const GRAY_OPEN = `${ANSI_ESCAPE}[90m`;
const CYAN_OPEN = `${ANSI_ESCAPE}[36m`;
const BOLD_OPEN = `${ANSI_ESCAPE}[1m`;

function createIo(preferenceOverrides: Partial<OutputPreferences>, captured: CapturedConsoleStreams): ConsoleIo
{
    const preferences: OutputPreferences = {
        verbosity: Verbosity.Normal,
        interactive: false,
        ansiMode: AnsiMode.Never,
        ...preferenceOverrides,
    };

    return new ConsoleIo(preferences, captured.streams);
}

/**
 * Forces `process.stdin.isTTY` for the duration of `action`, restoring
 * the original state afterwards — the constructor's defensive
 * interactivity re-gate reads it, and the test runner's real stdin
 * state must not decide the outcome.
 */
function withStdinTty<ReturnType>(isTty: boolean, action: () => ReturnType): ReturnType
{
    const originalDescriptor = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");

    Object.defineProperty(process.stdin, "isTTY", { value: isTty, configurable: true, writable: true });

    try
    {
        return action();
    }
    finally
    {
        if (originalDescriptor === undefined)
        {
            Reflect.deleteProperty(process.stdin, "isTTY");
        }
        else
        {
            Object.defineProperty(process.stdin, "isTTY", originalDescriptor);
        }
    }
}

describe("ConsoleIo", () => {
    describe("ANSI resolution at construction", () => {
        test("AnsiMode exposes exactly the three user-facing policy strings", () => {
            expect(AnsiMode.Auto).toBe("auto");
            expect(AnsiMode.Always).toBe("always");
            expect(AnsiMode.Never).toBe("never");
        });

        test("Always forces ANSI on even when stdout is not a TTY", () => {
            const captured = CapturedConsoleStreams.create({ stdoutIsTty: false });
            const io = createIo({ ansiMode: AnsiMode.Always }, captured);

            expect(io.ansiEnabled).toBe(true);
        });

        test("Never forces ANSI off even when stdout is a TTY", () => {
            const captured = CapturedConsoleStreams.create({ stdoutIsTty: true });
            const io = createIo({ ansiMode: AnsiMode.Never }, captured);

            expect(io.ansiEnabled).toBe(false);
        });

        test("Auto follows the stdout TTY probe — on for a terminal", () => {
            const captured = CapturedConsoleStreams.create({ stdoutIsTty: true });
            const io = createIo({ ansiMode: AnsiMode.Auto }, captured);

            expect(io.ansiEnabled).toBe(true);
        });

        test("Auto follows the stdout TTY probe — off for a pipe", () => {
            const captured = CapturedConsoleStreams.create({ stdoutIsTty: false });
            const io = createIo({ ansiMode: AnsiMode.Auto }, captured);

            expect(io.ansiEnabled).toBe(false);
        });
    });

    describe("styles getter — exposes the same palette the write verbs use", () => {
        test("returns a StylePalette instance", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);

            expect(io.styles).toBeInstanceOf(StylePalette);
        });

        test("under Never the exposed palette styles to plain text", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({ ansiMode: AnsiMode.Never }, captured);

            expect(io.styles.info("plain")).toBe("plain");
        });

        test("under Always the styling seen through the getter matches what a verb writes", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({ ansiMode: AnsiMode.Always }, captured);

            io.info("linked");

            expect(captured.stdout()).toBe(`${io.styles.info("linked")}\n`);
        });
    });

    describe("verbosity state getters", () => {
        type VerbosityStateExpectation = {
            readonly levelName: string;
            readonly level: Verbosity;
            readonly isQuiet: boolean;
            readonly isVerbose: boolean;
            readonly isVeryVerbose: boolean;
            readonly isDebug: boolean;
        };

        const stateExpectations: readonly VerbosityStateExpectation[] = [
            { levelName: "Quiet", level: Verbosity.Quiet, isQuiet: true, isVerbose: false, isVeryVerbose: false, isDebug: false },
            { levelName: "Normal", level: Verbosity.Normal, isQuiet: false, isVerbose: false, isVeryVerbose: false, isDebug: false },
            { levelName: "Verbose", level: Verbosity.Verbose, isQuiet: false, isVerbose: true, isVeryVerbose: false, isDebug: false },
            { levelName: "VeryVerbose", level: Verbosity.VeryVerbose, isQuiet: false, isVerbose: true, isVeryVerbose: true, isDebug: false },
            { levelName: "Debug", level: Verbosity.Debug, isQuiet: false, isVerbose: true, isVeryVerbose: true, isDebug: true },
        ];

        for (const expectation of stateExpectations)
        {
            test(`at ${expectation.levelName} the getters report the level and its cumulative thresholds`, () => {
                const captured = CapturedConsoleStreams.create();
                const io = createIo({ verbosity: expectation.level }, captured);

                expect(io.verbosity).toBe(expectation.level);
                expect(io.isQuiet()).toBe(expectation.isQuiet);
                expect(io.isVerbose()).toBe(expectation.isVerbose);
                expect(io.isVeryVerbose()).toBe(expectation.isVeryVerbose);
                expect(io.isDebug()).toBe(expectation.isDebug);
            });
        }
    });

    describe("interactive — the defensive re-gate on top of the resolved preference", () => {
        test("interactive when the preference is on, both ends are TTYs, and the run is not quiet", () => {
            const captured = CapturedConsoleStreams.create({ stdoutIsTty: true });

            const isInteractive = withStdinTty(true, () => createIo({ interactive: true }, captured).interactive);

            expect(isInteractive).toBe(true);
        });

        test("a quiet run is never interactive, even with TTYs on both ends", () => {
            const captured = CapturedConsoleStreams.create({ stdoutIsTty: true });

            const isInteractive = withStdinTty(true, () =>
                createIo({ interactive: true, verbosity: Verbosity.Quiet }, captured).interactive);

            expect(isInteractive).toBe(false);
        });

        test("interactive: false in the preferences wins over a fully interactive terminal", () => {
            const captured = CapturedConsoleStreams.create({ stdoutIsTty: true });

            const isInteractive = withStdinTty(true, () => createIo({ interactive: false }, captured).interactive);

            expect(isInteractive).toBe(false);
        });

        test("a piped stdout (not a TTY) disables interactivity", () => {
            const captured = CapturedConsoleStreams.create({ stdoutIsTty: false });

            const isInteractive = withStdinTty(true, () => createIo({ interactive: true }, captured).interactive);

            expect(isInteractive).toBe(false);
        });

        test("a piped stdin (not a TTY) disables interactivity", () => {
            const captured = CapturedConsoleStreams.create({ stdoutIsTty: true });

            const isInteractive = withStdinTty(false, () => createIo({ interactive: true }, captured).interactive);

            expect(isInteractive).toBe(false);
        });
    });

    describe("write verbs — plain output under AnsiMode.Never", () => {
        test("line writes the exact message to stdout with a trailing newline, touching nothing on stderr", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);

            io.line("plain message");

            expect(captured.stdout()).toBe("plain message\n");
            expect(captured.stderr()).toBe("");
        });

        test("newline() writes a single blank line by default", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);

            io.newline();

            expect(captured.stdout()).toBe("\n");
        });

        test("newline(3) writes exactly three blank lines", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);

            io.newline(3);

            expect(captured.stdout()).toBe("\n\n\n");
        });

        test("newline(0) writes nothing", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);

            io.newline(0);

            expect(captured.stdout()).toBe("");
        });

        test("info writes the plain message to stdout", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);

            io.info("build ready");

            expect(captured.stdout()).toBe("build ready\n");
            expect(captured.stderr()).toBe("");
        });

        test("comment writes the plain message to stdout", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);

            io.comment("aside");

            expect(captured.stdout()).toBe("aside\n");
        });

        test("question writes the plain message to stdout", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);

            io.question("continue?");

            expect(captured.stdout()).toBe("continue?\n");
        });

        test("success carries no tick glyph when ANSI is off — output must stay copy-paste plain", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);

            io.success("migrated");

            expect(captured.stdout()).toBe("migrated\n");
        });

        test("warn targets stderr, not stdout", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);

            io.warn("deprecated flag");

            expect(captured.stderr()).toBe("deprecated flag\n");
            expect(captured.stdout()).toBe("");
        });

        test("error targets stderr, not stdout", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);

            io.error("boom");

            expect(captured.stderr()).toBe("boom\n");
            expect(captured.stdout()).toBe("");
        });

        test("alert writes a padded message framed by blank lines on stderr", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);

            io.alert("disk full");

            expect(captured.stderr()).toBe("\n  disk full  \n\n");
            expect(captured.stdout()).toBe("");
        });

        test("commandHint frames a single command with the default lead and two-space indentation", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);

            io.commandHint("bun voltis migrate");

            expect(captured.stdout()).toBe("\nNext, run:\n\n  bun voltis migrate\n\n");
        });

        test("commandHint accepts a custom lead line", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);

            io.commandHint("bun voltis serve", { lead: "Then start the server:" });

            expect(captured.stdout()).toBe("\nThen start the server:\n\n  bun voltis serve\n\n");
        });

        test("commandHint renders every command in an array on its own indented line", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);

            io.commandHint(["bun install", "bun voltis serve"]);

            expect(captured.stdout()).toBe("\nNext, run:\n\n  bun install\n  bun voltis serve\n\n");
        });

        test("commandHint with an empty command array still prints the lead framing (degenerate but harmless)", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);

            io.commandHint([]);

            expect(captured.stdout()).toBe("\nNext, run:\n\n\n");
        });

        test("no verb leaks an escape sequence anywhere when ANSI is off", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);

            io.line("line");
            io.info("info");
            io.comment("comment");
            io.question("question");
            io.success("success");
            io.warn("warn");
            io.error("error");
            io.alert("alert");
            io.commandHint("bun voltis build");

            expect(captured.stdout()).not.toContain(ANSI_ESCAPE);
            expect(captured.stderr()).not.toContain(ANSI_ESCAPE);
        });
    });

    describe("write verbs — styled output under AnsiMode.Always", () => {
        test("info styles the message blue", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({ ansiMode: AnsiMode.Always }, captured);

            io.info("build ready");

            expect(captured.stdout()).toContain(BLUE_OPEN);
            expect(captured.stdout()).toContain("build ready");
        });

        test("comment styles the message gray", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({ ansiMode: AnsiMode.Always }, captured);

            io.comment("aside");

            expect(captured.stdout()).toContain(GRAY_OPEN);
        });

        test("question styles the message cyan", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({ ansiMode: AnsiMode.Always }, captured);

            io.question("continue?");

            expect(captured.stdout()).toContain(CYAN_OPEN);
        });

        test("success leads with the tick glyph and styles the message green", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({ ansiMode: AnsiMode.Always }, captured);

            io.success("migrated");

            expect(captured.stdout().startsWith("✔ ")).toBe(true);
            expect(captured.stdout()).toContain(GREEN_OPEN);
        });

        test("warn styles the stderr message yellow", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({ ansiMode: AnsiMode.Always }, captured);

            io.warn("deprecated flag");

            expect(captured.stderr()).toContain(YELLOW_OPEN);
        });

        test("error styles the stderr message bold red", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({ ansiMode: AnsiMode.Always }, captured);

            io.error("boom");

            expect(captured.stderr()).toContain(RED_OPEN);
            expect(captured.stderr()).toContain(BOLD_OPEN);
        });

        test("alert renders the padded message as white-on-red", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({ ansiMode: AnsiMode.Always }, captured);

            io.alert("disk full");

            expect(captured.stderr()).toContain(BG_RED_OPEN);
            expect(captured.stderr()).toContain(WHITE_OPEN);
            expect(captured.stderr()).toContain("  disk full  ");
        });

        test("commandHint styles each command bold cyan for visual lift while keeping the two-space indent", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({ ansiMode: AnsiMode.Always }, captured);

            io.commandHint("bun voltis migrate");

            expect(captured.stdout()).toContain(CYAN_OPEN);
            expect(captured.stdout()).toContain(BOLD_OPEN);
            expect(captured.stdout()).toContain(`  ${CYAN_OPEN}`);
        });
    });

    describe("quiet mode — noise is silenced, failures are not", () => {
        test("quiet suppresses every noise verb on both streams", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({ verbosity: Verbosity.Quiet }, captured);

            io.line("line");
            io.newline();
            io.info("info");
            io.comment("comment");
            io.question("question");
            io.success("success");
            io.warn("warn");
            io.commandHint("bun voltis serve");

            expect(captured.stdout()).toBe("");
            expect(captured.stderr()).toBe("");
        });

        test("error still emits on stderr under quiet", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({ verbosity: Verbosity.Quiet }, captured);

            io.error("boom");

            expect(captured.stderr()).toBe("boom\n");
        });

        test("alert still emits its full padded block on stderr under quiet", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({ verbosity: Verbosity.Quiet }, captured);

            io.alert("disk full");

            expect(captured.stderr()).toBe("\n  disk full  \n\n");
        });
    });

    describe("WriteOptions.verbosity — per-line minimum thresholds", () => {
        test("a Verbose-gated line is suppressed at Normal", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({ verbosity: Verbosity.Normal }, captured);

            io.line("verbose detail", { verbosity: Verbosity.Verbose });

            expect(captured.stdout()).toBe("");
        });

        test("a Verbose-gated line emits at Verbose", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({ verbosity: Verbosity.Verbose }, captured);

            io.line("verbose detail", { verbosity: Verbosity.Verbose });

            expect(captured.stdout()).toBe("verbose detail\n");
        });

        test("a Debug-gated line stays suppressed at VeryVerbose and emits at Debug", () => {
            const capturedAtVeryVerbose = CapturedConsoleStreams.create();
            const ioAtVeryVerbose = createIo({ verbosity: Verbosity.VeryVerbose }, capturedAtVeryVerbose);

            ioAtVeryVerbose.line("debug detail", { verbosity: Verbosity.Debug });

            expect(capturedAtVeryVerbose.stdout()).toBe("");

            const capturedAtDebug = CapturedConsoleStreams.create();
            const ioAtDebug = createIo({ verbosity: Verbosity.Debug }, capturedAtDebug);

            ioAtDebug.line("debug detail", { verbosity: Verbosity.Debug });

            expect(capturedAtDebug.stdout()).toBe("debug detail\n");
        });

        test("info honours the same per-line minimum as line", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({ verbosity: Verbosity.Normal }, captured);

            io.info("verbose info", { verbosity: Verbosity.Verbose });

            expect(captured.stdout()).toBe("");
        });

        test("warn with a verbosity minimum stays silent below it and emits on stderr at it", () => {
            const capturedBelow = CapturedConsoleStreams.create();
            const ioBelow = createIo({ verbosity: Verbosity.Normal }, capturedBelow);

            ioBelow.warn("verbose warning", { verbosity: Verbosity.Verbose });

            expect(capturedBelow.stderr()).toBe("");

            const capturedAt = CapturedConsoleStreams.create();
            const ioAt = createIo({ verbosity: Verbosity.Verbose }, capturedAt);

            ioAt.warn("verbose warning", { verbosity: Verbosity.Verbose });

            expect(capturedAt.stderr()).toBe("verbose warning\n");
        });
    });

    describe("adversarial input — write verbs must never corrupt a message", () => {
        test("emoji and multi-byte text pass through line unmangled", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);
            const message = "\u{1F680} caf" + String.fromCharCode(0xe9) + " \u{1F30D}";

            io.line(message);

            expect(captured.stdout()).toBe(`${message}\n`);
        });

        test("combining marks survive a styled verb without silent normalisation", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);
            const decomposed = "e" + String.fromCharCode(0x0301); // e + U+0301 combining acute

            io.info(decomposed);

            expect(captured.stdout()).toBe(`${decomposed}\n`);
            expect(captured.stdout().charCodeAt(1)).toBe(0x0301);
        });

        test("an empty message still writes a bare newline", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);

            io.line("");

            expect(captured.stdout()).toBe("\n");
        });

        test("an embedded newline in a message passes through untouched", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);

            io.line("first\nsecond");

            expect(captured.stdout()).toBe("first\nsecond\n");
        });
    });

    describe("sanitise — the untrusted-echo guard", () => {
        test("strips control characters from an untrusted value so it can be interpolated into a verb", () => {
            const captured = CapturedConsoleStreams.create();
            const io = createIo({}, captured);

            expect(io.sanitise("a\u0000b\u001B[2Kc")).toBe("ab[2Kc");
        });

        test("sanitising the value keeps the verb's own palette styling intact — only the injected introducer is defanged", () => {
            const captured = CapturedConsoleStreams.create({ stdoutIsTty: true, stderrIsTty: true });
            const io = createIo({ ansiMode: AnsiMode.Always }, captured);

            io.error(io.sanitise("\u001B[31minjected"));

            // The defanged remainder is visible as plain text…
            expect(captured.stderr()).toContain("[31minjected");

            // …the injected sequence never appears armed…
            expect(captured.stderr().includes("\u001B[31minjected")).toBe(false);

            // …and the palette's own styling escapes still wrap the line.
            expect(captured.stderr().includes("\u001B")).toBe(true);
        });
    });

    describe("box — kept within the terminal's width", () => {
        const longValue = "Could not establish a database connection to postgres://voltis@localhost:5432/voltis_dev";

        function boxLineWidthsOf(captured: CapturedConsoleStreams): number[]
        {
            return captured.stdout().trimEnd().split("\n").map((boxLine) => Bun.stringWidth(boxLine));
        }

        test("a terminal's width keeps every line of the box within it", () => {
            const captured = CapturedConsoleStreams.create({ stdoutIsTty: true, stdoutColumns: 40 });

            createIo({}, captured).box("Voltis", [{ label: "Database", value: longValue }]);

            expect(Math.max(...boxLineWidthsOf(captured))).toBeLessThanOrEqual(40);
            expect(new Set(boxLineWidthsOf(captured)).size).toBe(1);
        });

        test("output that is not a terminal gets the box at its content's width, even when the stream reports a width", () => {
            const captured = CapturedConsoleStreams.create({ stdoutIsTty: false, stdoutColumns: 40 });

            createIo({}, captured).box("Voltis", [{ label: "Database", value: longValue }]);

            expect(captured.stdout()).toContain(longValue);
            expect(Math.max(...boxLineWidthsOf(captured))).toBeGreaterThan(40);
        });

        test("a terminal that reports no width gets the box at its content's width", () => {
            const captured = CapturedConsoleStreams.create({ stdoutIsTty: true });

            createIo({}, captured).box("Voltis", [{ label: "Database", value: longValue }]);

            expect(captured.stdout()).toContain(longValue);
        });

        test("the width is read at each box, so a terminal resized between two boxes is followed", () => {
            const captured = CapturedConsoleStreams.create({ stdoutIsTty: true, stdoutColumns: 40 });
            const io = createIo({}, captured);

            io.box(null, [longValue]);
            const firstBoxWidth = boxLineWidthsOf(captured)[0] ?? 0;

            Object.defineProperty(captured.streams.stdout, "columns", { value: 60, configurable: true, writable: true });
            io.box(null, [longValue]);
            const secondBoxWidth = boxLineWidthsOf(captured).at(-1) ?? 0;

            expect(firstBoxWidth).toBeLessThanOrEqual(40);
            expect(secondBoxWidth).toBeGreaterThan(40);
            expect(secondBoxWidth).toBeLessThanOrEqual(60);
        });
    });

    describe("identity", () => {
        test("the static displayName survives minification as the class's readable name", () => {
            expect(ConsoleIo.displayName).toBe("ConsoleIo");
        });
    });
});
