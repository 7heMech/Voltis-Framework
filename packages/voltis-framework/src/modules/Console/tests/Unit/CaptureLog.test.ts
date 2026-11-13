import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, closeSync, mkdirSync, statSync, writeFileSync, writeSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join as joinPath } from "node:path";

import { CaptureLog } from "@voltis/modules/Console/ServerControl/CaptureLog";

/**
 * `CaptureLog` is where a detached process's raw stdout and stderr go:
 * the server's `server-console.log` and the queue supervisor's
 * `queue-console.log` are both this class at a path of their own, and
 * `server:start` and `queue:start` tail it when a start fails.
 * `ServerCaptureLog.test.ts` already pins the server's path, appending
 * across sessions, a missing file, byte sizing of an emoji written whole,
 * the offset that excludes an earlier run, an offset past the end, and
 * `maxLines` at 0, 5, 40 and 1000. This file pins what the base class owns
 * beyond that: any path, the file's permissions, failures other than
 * absence, an offset that lands inside a multi-byte character, a file
 * that ends mid-character, Windows line endings, and the `maxLines`
 * values the existing cases leave out.
 *
 * Every case runs against a per-test temp root.
 */

const REPLACEMENT_CHARACTER = String.fromCodePoint(0xFFFD);

/** The four UTF-8 bytes of U+1F642, the slightly smiling face. */
const SMILING_FACE_BYTES = Buffer.from([0xF0, 0x9F, 0x99, 0x82]);

let tempRootPath: string;

function captureLogAt(...pathSegments: string[]): CaptureLog
{
    return new CaptureLog(joinPath(tempRootPath, ...pathSegments));
}

/** Plants `contents` at the capture log's path, as a child's raw writes would leave them. */
function writeCaptureContents(captureLog: CaptureLog, contents: string | Buffer): void
{
    mkdirSync(dirname(captureLog.path), { recursive: true });
    writeFileSync(captureLog.path, contents);
}

/** Runs `operation` and hands back what it threw, failing the case when it throws nothing. */
function thrownBy(operation: () => unknown): NodeJS.ErrnoException
{
    try
    {
        operation();
    }
    catch (thrown)
    {
        return thrown as NodeJS.ErrnoException;
    }

    throw new Error("Expected the operation to throw, but it completed.");
}

/** Puts a regular file where the capture log's parent directory should be. */
function blockParentDirectoryWithFile(): CaptureLog
{
    writeFileSync(joinPath(tempRootPath, "logs"), "a file, not a directory\n", "utf-8");

    return captureLogAt("logs", "queue-console.log");
}

beforeEach(async () =>
{
    tempRootPath = await mkdtemp(joinPath(tmpdir(), "voltis-capture-log-base-"));
});

afterEach(async () =>
{
    await rm(tempRootPath, { recursive: true, force: true });
});

describe("CaptureLog at any path", () =>
{
    test("the path is exactly the one it was constructed with, with no directory layout of its own added", () =>
    {
        const absolutePath = joinPath(tempRootPath, "custom", "child-output.log");

        expect(new CaptureLog(absolutePath).path).toBe(absolutePath);
    });

    test("openForAppend creates every missing parent of an arbitrary path and returns a descriptor the child's output can be written through", () =>
    {
        const captureLog = captureLogAt("one", "two", "three", "queue-console.log");
        const appendFileDescriptor = captureLog.openForAppend();

        try
        {
            writeSync(appendFileDescriptor, "supervisor started\n");
        }
        finally
        {
            closeSync(appendFileDescriptor);
        }

        expect(captureLog.tailFrom(0)).toBe("supervisor started");
    });

    test("a capture log it creates is readable by everyone, writable by its owner only, and never executable", () =>
    {
        const captureLog = captureLogAt("queue-console.log");

        // A zero umask lets the mode the class asks for through unchanged,
        // so the assertion reads that mode rather than this machine's umask.
        const previousUmask = process.umask(0);
        let createdMode: number;

        try
        {
            closeSync(captureLog.openForAppend());
            createdMode = statSync(captureLog.path).mode & 0o777;
        }
        finally
        {
            process.umask(previousUmask);
        }

        expect(createdMode.toString(8)).toBe("644");
    });

    test("openForAppend leaves the permissions of an existing capture log as the operator set them", () =>
    {
        const captureLog = captureLogAt("queue-console.log");

        writeCaptureContents(captureLog, "earlier run\n");
        chmodSync(captureLog.path, 0o600);

        closeSync(captureLog.openForAppend());

        expect((statSync(captureLog.path).mode & 0o777).toString(8)).toBe("600");
    });
});

describe("CaptureLog — failures other than a missing file fail loud", () =>
{
    test("sizeNow under a regular file where a directory should be rethrows ENOTDIR, since only ENOENT means nothing was written yet", () =>
    {
        expect(thrownBy(() => blockParentDirectoryWithFile().sizeNow()).code).toBe("ENOTDIR");
    });

    test("tailFrom under a regular file where a directory should be rethrows ENOTDIR rather than reporting an empty tail", () =>
    {
        expect(thrownBy(() => blockParentDirectoryWithFile().tailFrom(0)).code).toBe("ENOTDIR");
    });

    test("openForAppend onto a directory at the path throws EISDIR, before any child could be handed it as its output", () =>
    {
        const captureLog = captureLogAt("queue-console.log");

        mkdirSync(captureLog.path);

        expect(thrownBy(() => captureLog.openForAppend()).code).toBe("EISDIR");
    });

    test("tailFrom on a directory at the path rethrows EISDIR rather than reporting an empty tail", () =>
    {
        const captureLog = captureLogAt("queue-console.log");

        mkdirSync(captureLog.path);

        expect(thrownBy(() => captureLog.tailFrom(0)).code).toBe("EISDIR");
    });

    // Regression: the size read off a directory's own entry (64 bytes on
    // macOS, 4096 on many Linux filesystems) was taken for earlier output
    // to skip.
    test("regression: sizeNow on a directory at the path is 0, never the size of the directory's own entry, since it holds no output", () =>
    {
        const captureLog = captureLogAt("queue-console.log");

        mkdirSync(captureLog.path);
        writeFileSync(joinPath(captureLog.path, "inside.txt"), "x".repeat(10_000), "utf-8");

        expect(statSync(captureLog.path).size).toBeGreaterThan(0);
        expect(captureLog.sizeNow()).toBe(0);
    });
});

describe("CaptureLog.tailFrom — an offset that lands inside a multi-byte character", () =>
{
    // Byte layout: "ab" (0-1), the four-byte face (2-5), "tail\n" (6-10).
    const contentsWithFace = Buffer.concat([Buffer.from("ab"), SMILING_FACE_BYTES, Buffer.from("tail\n")]);

    test("an offset on the character's first byte keeps it whole", () =>
    {
        const captureLog = captureLogAt("queue-console.log");

        writeCaptureContents(captureLog, contentsWithFace);

        expect(captureLog.tailFrom(2)).toBe("\u{1F642}tail");
    });

    const splitOffsets: ReadonlyArray<readonly [offset: number, orphanedBytes: number]> = [[3, 3], [4, 2], [5, 1]];

    for (const [offset, orphanedBytes] of splitOffsets)
    {
        test(`an offset ${offset - 2} byte(s) into the character turns each of its ${orphanedBytes} orphaned byte(s) into a replacement character, and the text after it is intact`, () =>
        {
            const captureLog = captureLogAt("queue-console.log");

            writeCaptureContents(captureLog, contentsWithFace);

            expect(captureLog.tailFrom(offset)).toBe(`${REPLACEMENT_CHARACTER.repeat(orphanedBytes)}tail`);
        });
    }

    test("an offset inside a two-byte character leaves one replacement character for its second byte", () =>
    {
        const captureLog = captureLogAt("queue-console.log");

        // "éx\n": the "é" is 0xC3 0xA9, and the offset skips the 0xC3.
        writeCaptureContents(captureLog, Buffer.from([0xC3, 0xA9, 0x78, 0x0A]));

        expect(captureLog.tailFrom(1)).toBe(`${REPLACEMENT_CHARACTER}x`);
    });

    test("a file whose last write stopped partway through a character, as a killed child leaves it, ends in a replacement character and keeps the line", () =>
    {
        const captureLog = captureLogAt("queue-console.log");

        writeCaptureContents(captureLog, Buffer.concat([Buffer.from("FATAL: worker killed "), SMILING_FACE_BYTES.subarray(0, 2)]));

        expect(captureLog.tailFrom(0)).toBe(`FATAL: worker killed ${REPLACEMENT_CHARACTER}`);
    });
});

describe("CaptureLog.tailFrom — the maxLines budget", () =>
{
    test("a budget a little larger than the line count keeps every line, rather than counting back from the end past the first line", () =>
    {
        // Regression class: without the clamp at zero, a start index of
        // lineCount - maxLines goes negative, and a negative slice start
        // counts back from the end, keeping only the last line or two.
        const captureLog = captureLogAt("queue-console.log");

        writeCaptureContents(captureLog, "first\nsecond\nthird\n");

        expect(captureLog.tailFrom(0, 4)).toBe("first\nsecond\nthird");
        expect(captureLog.tailFrom(0, 5)).toBe("first\nsecond\nthird");
    });

    test("a budget of one keeps only the final line, the trailing newline taking no slot", () =>
    {
        const captureLog = captureLogAt("queue-console.log");

        writeCaptureContents(captureLog, "first\nsecond\nthird\n");

        expect(captureLog.tailFrom(0, 1)).toBe("third");
    });

    test("an unbounded budget keeps every line", () =>
    {
        const captureLog = captureLogAt("queue-console.log");

        writeCaptureContents(captureLog, "first\nsecond\nthird\n");

        expect(captureLog.tailFrom(0, Number.POSITIVE_INFINITY)).toBe("first\nsecond\nthird");
    });

    test("a negative budget keeps nothing, as a budget of zero does", () =>
    {
        const captureLog = captureLogAt("queue-console.log");

        writeCaptureContents(captureLog, "first\nsecond\nthird\n");

        expect(captureLog.tailFrom(0, -1)).toBe("");
    });

    test("a child writing Windows line endings gets one line per line: the carriage return stays in the line for the renderer to strip, and the final terminator takes no slot", () =>
    {
        const captureLog = captureLogAt("queue-console.log");

        writeCaptureContents(captureLog, "first\r\nsecond\r\nthird\r\n");

        const tailLines = captureLog.tailFrom(0, 2).split("\n");

        expect(tailLines).toEqual(["second\r", "third"]);
    });
});
