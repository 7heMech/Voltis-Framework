import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { closeSync, existsSync, readFileSync, writeSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join as joinPath } from "node:path";

import { ServerCaptureLog } from "@voltis/modules/Console/ServerControl/ServerCaptureLog";

/**
 * ServerCaptureLog is the detached child's raw stdio destination. These
 * tests exercise the real class against a per-test temp root: path
 * composition, append-mode fd semantics, byte-accurate sizing, and the
 * offset-based tail used for launch-failure diagnostics.
 */

let tempBasePath: string;

beforeEach(async () =>
{
    tempBasePath = await mkdtemp(joinPath(tmpdir(), "voltis-server-capture-log-"));
});

afterEach(async () =>
{
    await rm(tempBasePath, { recursive: true, force: true });
});

/**
 * One "session" against the capture log: open for append, write the
 * payload through the returned fd, close — the same shape the launcher
 * uses around a spawn.
 */
function writeThroughAppendSession(captureLog: ServerCaptureLog, payload: string): void
{
    const appendFileDescriptor = captureLog.openForAppend();

    try
    {
        writeSync(appendFileDescriptor, payload);
    }
    finally
    {
        closeSync(appendFileDescriptor);
    }
}

function numberedLines(firstLineNumber: number, lastLineNumber: number): string[]
{
    const lines: string[] = [];

    for (let lineNumber = firstLineNumber; lineNumber <= lastLineNumber; lineNumber += 1)
    {
        lines.push(`line ${lineNumber}`);
    }

    return lines;
}

describe("ServerCaptureLog path composition", () =>
{
    test("path composes <base>/storage/logs/server-console.log from the base path", () =>
    {
        const captureLog = new ServerCaptureLog("/srv/example-app");

        expect(captureLog.path).toBe(joinPath("/srv/example-app", "storage", "logs", "server-console.log"));
        expect(captureLog.path.endsWith(joinPath("storage", "logs", "server-console.log"))).toBe(true);
    });
});

describe("ServerCaptureLog openForAppend", () =>
{
    test("creates the storage/logs directories when they do not exist and returns a usable append fd", () =>
    {
        const captureLog = new ServerCaptureLog(tempBasePath);

        expect(existsSync(dirname(captureLog.path))).toBe(false);

        writeThroughAppendSession(captureLog, "payload written through the fd\n");

        expect(existsSync(dirname(captureLog.path))).toBe(true);
        expect(readFileSync(captureLog.path, "utf-8")).toBe("payload written through the fd\n");
    });

    test("repeated openForAppend appends — two sessions land both payloads in write order, the second never truncates", () =>
    {
        const captureLog = new ServerCaptureLog(tempBasePath);

        writeThroughAppendSession(captureLog, "first session line\n");
        writeThroughAppendSession(captureLog, "second session line\n");

        expect(readFileSync(captureLog.path, "utf-8")).toBe("first session line\nsecond session line\n");
    });
});

describe("ServerCaptureLog sizeNow", () =>
{
    test("returns 0 when the capture log file does not exist yet", () =>
    {
        const captureLog = new ServerCaptureLog(tempBasePath);

        expect(existsSync(captureLog.path)).toBe(false);
        expect(captureLog.sizeNow()).toBe(0);
    });

    test("returns the UTF-8 byte size, not the UTF-16 length — an emoji counts 4 bytes but 2 code units", () =>
    {
        const captureLog = new ServerCaptureLog(tempBasePath);

        // "ok🙂" is 2 ASCII bytes + a 4-byte UTF-8 emoji = 6 bytes,
        // while the in-memory string length is only 4 UTF-16 code units.
        writeThroughAppendSession(captureLog, "ok\u{1F642}");

        expect(captureLog.sizeNow()).toBe(6);
        expect("ok\u{1F642}".length).toBe(4);
        expect(captureLog.sizeNow()).not.toBe("ok\u{1F642}".length);
    });
});

describe("ServerCaptureLog tailFrom", () =>
{
    test("returns the empty string when the file does not exist, even with a positive offset", () =>
    {
        const captureLog = new ServerCaptureLog(tempBasePath);

        expect(existsSync(captureLog.path)).toBe(false);
        expect(captureLog.tailFrom(0)).toBe("");
        expect(captureLog.tailFrom(128)).toBe("");
    });

    test("returns the empty string when nothing was written after the captured offset", () =>
    {
        const captureLog = new ServerCaptureLog(tempBasePath);

        writeThroughAppendSession(captureLog, "previous run output\n");

        const offsetBeforeSpawn = captureLog.sizeNow();

        expect(captureLog.tailFrom(offsetBeforeSpawn)).toBe("");
    });

    test("returns only content written after the offset — a previous run's accumulation is excluded", () =>
    {
        const captureLog = new ServerCaptureLog(tempBasePath);

        writeThroughAppendSession(captureLog, "stale output from an earlier run\n");

        const offsetBeforeSpawn = captureLog.sizeNow();

        writeThroughAppendSession(captureLog, "fresh failure output\n");

        const tail = captureLog.tailFrom(offsetBeforeSpawn);

        expect(tail).toBe("fresh failure output");
        expect(tail.includes("stale")).toBe(false);
    });

    test("default maxLines keeps exactly the last 40 of 50 post-offset lines — the first surviving line is line 11", () =>
    {
        const captureLog = new ServerCaptureLog(tempBasePath);

        const offsetBeforeSpawn = captureLog.sizeNow();

        // No trailing newline: the final split segment is "line 50",
        // so the 40-line budget spans lines 11 through 50 inclusive.
        writeThroughAppendSession(captureLog, numberedLines(1, 50).join("\n"));

        const tailLines = captureLog.tailFrom(offsetBeforeSpawn).split("\n");

        expect(tailLines.length).toBe(40);
        expect(tailLines[0]).toBe("line 11");
        expect(tailLines[39]).toBe("line 50");
        expect(tailLines).not.toContain("line 10");
    });

    test("a trailing newline terminates the final line without consuming a maxLines slot — newline-terminated content still yields the full 40 visible lines", () =>
    {
        // Regression: the trailing newline's empty split segment used to
        // occupy one of the 40 slots (trimEnd removed it afterwards), so
        // the realistic console-output shape — newline-terminated —
        // surfaced only 39 visible lines with the window starting one
        // line late.
        const captureLog = new ServerCaptureLog(tempBasePath);

        const offsetBeforeSpawn = captureLog.sizeNow();

        writeThroughAppendSession(captureLog, `${numberedLines(1, 50).join("\n")}\n`);

        const tailLines = captureLog.tailFrom(offsetBeforeSpawn).split("\n");

        expect(tailLines.length).toBe(40);
        expect(tailLines[0]).toBe("line 11");
        expect(tailLines[39]).toBe("line 50");
    });

    test("interior blank lines are real output and still count towards the maxLines budget", () =>
    {
        const captureLog = new ServerCaptureLog(tempBasePath);

        const offsetBeforeSpawn = captureLog.sizeNow();

        // Three visible lines, the middle one blank — only the trailing
        // TERMINATOR is exempt from the budget, never interior blanks.
        writeThroughAppendSession(captureLog, "first\n\nlast\n");

        expect(captureLog.tailFrom(offsetBeforeSpawn, 3)).toBe("first\n\nlast");
        expect(captureLog.tailFrom(offsetBeforeSpawn, 2)).toBe("\nlast");
    });

    test("an explicit maxLines of 5 keeps only the last 5 post-offset lines", () =>
    {
        const captureLog = new ServerCaptureLog(tempBasePath);

        const offsetBeforeSpawn = captureLog.sizeNow();

        writeThroughAppendSession(captureLog, numberedLines(1, 50).join("\n"));

        const tailLines = captureLog.tailFrom(offsetBeforeSpawn, 5).split("\n");

        expect(tailLines.length).toBe(5);
        expect(tailLines[0]).toBe("line 46");
        expect(tailLines[4]).toBe("line 50");
    });

    test("a maxLines larger than the available line count returns every post-offset line", () =>
    {
        const captureLog = new ServerCaptureLog(tempBasePath);

        const offsetBeforeSpawn = captureLog.sizeNow();

        writeThroughAppendSession(captureLog, numberedLines(1, 3).join("\n"));

        expect(captureLog.tailFrom(offsetBeforeSpawn, 1000)).toBe("line 1\nline 2\nline 3");
    });

    test("a maxLines of 0 keeps nothing", () =>
    {
        const captureLog = new ServerCaptureLog(tempBasePath);

        const offsetBeforeSpawn = captureLog.sizeNow();

        writeThroughAppendSession(captureLog, numberedLines(1, 3).join("\n"));

        expect(captureLog.tailFrom(offsetBeforeSpawn, 0)).toBe("");
    });

    test("the trailing newline of the tailed content is trimmed — trimEnd contract", () =>
    {
        const captureLog = new ServerCaptureLog(tempBasePath);

        const offsetBeforeSpawn = captureLog.sizeNow();

        writeThroughAppendSession(captureLog, "boot fatal: missing APP_KEY\n");

        expect(captureLog.tailFrom(offsetBeforeSpawn)).toBe("boot fatal: missing APP_KEY");
    });

    test("an offset larger than the file returns the empty string rather than throwing — the Math.min clamp covers a truncation between sizeNow and tailFrom", () =>
    {
        const captureLog = new ServerCaptureLog(tempBasePath);

        writeThroughAppendSession(captureLog, "short content\n");

        const currentSize = captureLog.sizeNow();

        // A rotation or truncation between the sizeNow reading and the
        // tail read leaves the stored offset beyond the file's end; the
        // clamp turns that into an empty tail instead of a throw.
        expect(captureLog.tailFrom(currentSize + 1000)).toBe("");
        expect(captureLog.tailFrom(Number.MAX_SAFE_INTEGER)).toBe("");
    });

    test("an offset taken at a clean byte boundary keeps a subsequent emoji intact — no U+FFFD replacement in the tail", () =>
    {
        const captureLog = new ServerCaptureLog(tempBasePath);

        writeThroughAppendSession(captureLog, "ascii seed line\n");

        const offsetBeforeSpawn = captureLog.sizeNow();

        writeThroughAppendSession(captureLog, "ready \u{1F642} emoji intact");

        const tail = captureLog.tailFrom(offsetBeforeSpawn);
        const replacementCharacter = String.fromCodePoint(0xFFFD);

        expect(tail).toBe("ready \u{1F642} emoji intact");
        expect(tail.includes(replacementCharacter)).toBe(false);
    });
});
