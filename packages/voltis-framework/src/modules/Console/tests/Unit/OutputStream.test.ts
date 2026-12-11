import { describe, expect, test } from "bun:test";

import { OutputStream } from "#voltis/modules/Console/Io/OutputStream";
import { Verbosity } from "#voltis/modules/Console/Io/Verbosity";

/**
 * OutputStream is the single write funnel: it owns the two streams and
 * the verbosity gate. These tests pin the gate comparator (a stdout
 * line emits only when the active verbosity meets its minimum), the
 * quiet semantics on stderr (`ignoreQuiet` is the error/alert escape
 * hatch), the exact newline framing, and that text passes through the
 * funnel byte-for-byte.
 */
type CapturedStream = {
    readonly stream: NodeJS.WriteStream;
    readonly output: () => string;
};

function createCapturedStream(isTty?: boolean): CapturedStream
{
    let capturedText = "";

    const stream = {
        isTTY: isTty,
        write: function (chunk: string): boolean
        {
            capturedText += chunk;

            return true;
        },
    } as unknown as NodeJS.WriteStream;

    return {
        stream: stream,
        output: () => capturedText,
    };
}

type CapturedOutputStream = {
    readonly outputStream: OutputStream;
    readonly stdout: () => string;
    readonly stderr: () => string;
};

function createOutputStream(verbosity: Verbosity, stdoutIsTty?: boolean): CapturedOutputStream
{
    const capturedStdout = createCapturedStream(stdoutIsTty);
    const capturedStderr = createCapturedStream(false);

    return {
        outputStream: new OutputStream(verbosity, capturedStdout.stream, capturedStderr.stream),
        stdout: capturedStdout.output,
        stderr: capturedStderr.output,
    };
}

type NamedVerbosityLevel = {
    readonly levelName: string;
    readonly level: Verbosity;
};

const allVerbosityLevels: readonly NamedVerbosityLevel[] = [
    { levelName: "Quiet", level: Verbosity.Quiet },
    { levelName: "Normal", level: Verbosity.Normal },
    { levelName: "Verbose", level: Verbosity.Verbose },
    { levelName: "VeryVerbose", level: Verbosity.VeryVerbose },
    { levelName: "Debug", level: Verbosity.Debug },
];

describe("OutputStream", () => {
    describe("Verbosity constants — the numeric contract the gate compares against", () => {
        test("the five levels hold their exact documented values, with Quiet below Normal", () => {
            expect(Verbosity.Quiet).toBe(-1);
            expect(Verbosity.Normal).toBe(0);
            expect(Verbosity.Verbose).toBe(1);
            expect(Verbosity.VeryVerbose).toBe(2);
            expect(Verbosity.Debug).toBe(3);
        });

        test("the levels are strictly ordered so the numeric gate comparison is meaningful", () => {
            expect(Verbosity.Quiet).toBeLessThan(Verbosity.Normal);
            expect(Verbosity.Normal).toBeLessThan(Verbosity.Verbose);
            expect(Verbosity.Verbose).toBeLessThan(Verbosity.VeryVerbose);
            expect(Verbosity.VeryVerbose).toBeLessThan(Verbosity.Debug);
        });
    });

    describe("toStdout — a line emits only when the active verbosity meets its minimum", () => {
        // Exhaustive gate matrix: every (active, minimum) pairing. This
        // documents the full funnel contract, including that Quiet (-1)
        // sits below every stdout line gated at Normal or above.
        for (const active of allVerbosityLevels)
        {
            for (const minimum of allVerbosityLevels)
            {
                const shouldWrite = active.level >= minimum.level;
                const outcome = shouldWrite ? "writes the line" : "suppresses the line";

                test(`active ${active.levelName} (${active.level}) with minimum ${minimum.levelName} (${minimum.level}) ${outcome}`, () => {
                    const captured = createOutputStream(active.level);

                    captured.outputStream.toStdout("gated line", minimum.level);

                    expect(captured.stdout()).toBe(shouldWrite ? "gated line\n" : "");
                });
            }
        }

        test("the default minimum is Normal — a quiet run suppresses a line written with no explicit minimum", () => {
            const captured = createOutputStream(Verbosity.Quiet);

            captured.outputStream.toStdout("default-gated");

            expect(captured.stdout()).toBe("");
        });

        test("the default minimum is Normal — a normal run emits a line written with no explicit minimum", () => {
            const captured = createOutputStream(Verbosity.Normal);

            captured.outputStream.toStdout("default-gated");

            expect(captured.stdout()).toBe("default-gated\n");
        });
    });

    describe("toStderr — quiet gating with the ignoreQuiet escape hatch", () => {
        test("a normal run writes stderr lines", () => {
            const captured = createOutputStream(Verbosity.Normal);

            captured.outputStream.toStderr("something went sideways");

            expect(captured.stderr()).toBe("something went sideways\n");
        });

        test("a quiet run suppresses stderr lines by default", () => {
            const captured = createOutputStream(Verbosity.Quiet);

            captured.outputStream.toStderr("noise");

            expect(captured.stderr()).toBe("");
        });

        test("ignoreQuiet lets a line through under quiet — quiet silences noise, never failures", () => {
            const captured = createOutputStream(Verbosity.Quiet);

            captured.outputStream.toStderr("fatal failure", { ignoreQuiet: true });

            expect(captured.stderr()).toBe("fatal failure\n");
        });

        test("an explicit ignoreQuiet: false is not an escape hatch — the quiet gate still applies", () => {
            const captured = createOutputStream(Verbosity.Quiet);

            captured.outputStream.toStderr("noise", { ignoreQuiet: false });

            expect(captured.stderr()).toBe("");
        });

        test("verbose runs write stderr lines without needing ignoreQuiet", () => {
            const captured = createOutputStream(Verbosity.Debug);

            captured.outputStream.toStderr("debug-time warning");

            expect(captured.stderr()).toBe("debug-time warning\n");
        });
    });

    describe("stream targeting — each funnel method touches only its own stream", () => {
        test("toStdout writes nothing to stderr", () => {
            const captured = createOutputStream(Verbosity.Normal);

            captured.outputStream.toStdout("stdout only");

            expect(captured.stdout()).toBe("stdout only\n");
            expect(captured.stderr()).toBe("");
        });

        test("toStderr writes nothing to stdout", () => {
            const captured = createOutputStream(Verbosity.Normal);

            captured.outputStream.toStderr("stderr only");

            expect(captured.stdout()).toBe("");
            expect(captured.stderr()).toBe("stderr only\n");
        });
    });

    describe("newline framing — exactly one trailing newline is appended per line", () => {
        test("an empty string still emits a bare newline", () => {
            const captured = createOutputStream(Verbosity.Normal);

            captured.outputStream.toStdout("");

            expect(captured.stdout()).toBe("\n");
        });

        test("text already ending in a newline gains a second one — the funnel does not deduplicate", () => {
            const captured = createOutputStream(Verbosity.Normal);

            captured.outputStream.toStdout("line\n");

            expect(captured.stdout()).toBe("line\n\n");
        });

        test("an embedded newline passes through untouched", () => {
            const captured = createOutputStream(Verbosity.Normal);

            captured.outputStream.toStdout("first\nsecond");

            expect(captured.stdout()).toBe("first\nsecond\n");
        });

        test("consecutive lines concatenate in write order", () => {
            const captured = createOutputStream(Verbosity.Normal);

            captured.outputStream.toStdout("one");
            captured.outputStream.toStdout("two");

            expect(captured.stdout()).toBe("one\ntwo\n");
        });
    });

    describe("isStdoutInteractiveTerminal — a strict TTY probe on the stdout stream", () => {
        test("reports true when stdout is a TTY", () => {
            const captured = createOutputStream(Verbosity.Normal, true);

            expect(captured.outputStream.isStdoutInteractiveTerminal()).toBe(true);
        });

        test("reports false when stdout is not a TTY", () => {
            const captured = createOutputStream(Verbosity.Normal, false);

            expect(captured.outputStream.isStdoutInteractiveTerminal()).toBe(false);
        });

        test("reports false when the stream exposes no isTTY flag at all (undefined is not true)", () => {
            const captured = createOutputStream(Verbosity.Normal, undefined);

            expect(captured.outputStream.isStdoutInteractiveTerminal()).toBe(false);
        });
    });

    describe("adversarial input — the funnel must pass text through byte-for-byte", () => {
        test("emoji and multi-byte text survive the funnel unmangled", () => {
            const captured = createOutputStream(Verbosity.Normal);
            const message = "\u{1F680} caf" + String.fromCharCode(0xe9) + " \u{1F30D}";

            captured.outputStream.toStdout(message);

            expect(captured.stdout()).toBe(`${message}\n`);
        });

        test("combining marks pass through without silent normalisation", () => {
            const captured = createOutputStream(Verbosity.Normal);
            const decomposed = "e" + String.fromCharCode(0x0301); // e + U+0301 combining acute

            captured.outputStream.toStdout(decomposed);

            expect(captured.stdout()).toBe(`${decomposed}\n`);
            expect(captured.stdout().length).toBe(3);
            expect(captured.stdout().charCodeAt(1)).toBe(0x0301);
        });

        test("control characters (NUL, DEL) pass through without being stripped or replaced", () => {
            const captured = createOutputStream(Verbosity.Normal);
            const nulCharacter = String.fromCharCode(0x00);
            const delCharacter = String.fromCharCode(0x7f);
            const message = `a${nulCharacter}b${delCharacter}c`;

            captured.outputStream.toStdout(message);

            expect(captured.stdout()).toBe(`${message}\n`);
            expect(captured.stdout().charCodeAt(1)).toBe(0x00);
            expect(captured.stdout().charCodeAt(3)).toBe(0x7f);
        });

        test("very long lines are written without truncation", () => {
            const captured = createOutputStream(Verbosity.Normal);
            const longLine = "x".repeat(100_000);

            captured.outputStream.toStdout(longLine);

            expect(captured.stdout().length).toBe(100_001);
            expect(captured.stdout()).toBe(`${longLine}\n`);
        });
    });

    describe("identity", () => {
        test("the static displayName survives minification as the class's readable name", () => {
            expect(OutputStream.displayName).toBe("OutputStream");
        });
    });
});
