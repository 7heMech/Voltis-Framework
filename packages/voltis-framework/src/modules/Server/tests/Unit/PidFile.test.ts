import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join as joinPath } from "node:path";

import { PidFile } from "@voltis/modules/Server/Instance/PidFile";

/**
 * `PidFile` is the plain-integer lock a detached process holds while it
 * runs: the server's `server.pid` and the queue supervisor's `queue.pid`
 * are both this class at a path of their own. `ServerPidFile.test.ts`
 * already pins the read contract through the server's path (missing,
 * empty, non-numeric, negative, zero, decimal, hex, exponent, twenty
 * digits, a directory on read, and idempotent removal). This file pins
 * what the base class owns beyond that: it works at any path it is given,
 * and every other value a hand-edited or half-written file can hold is
 * judged to the domain of a real pid, a positive safe integer written in
 * ASCII digits.
 *
 * Every case runs against a per-test temp root.
 */

const NO_BREAK_SPACE = String.fromCodePoint(0x00A0);
const BYTE_ORDER_MARK = String.fromCodePoint(0xFEFF);
const NUL = String.fromCodePoint(0x0000);
const LONE_HIGH_SURROGATE = String.fromCharCode(0xD800);
const ARABIC_INDIC_FORTY_TWO = String.fromCodePoint(0x0664, 0x0662);
const FULLWIDTH_FORTY_TWO = String.fromCodePoint(0xFF14, 0xFF12);

let tempRootPath: string;

/** A pid file at a path that has nothing to do with `storage/framework/`. */
function pidFileAt(...pathSegments: string[]): PidFile
{
    return new PidFile(joinPath(tempRootPath, ...pathSegments));
}

/**
 * Plant `contents` at the pid file's path and read it back, after
 * asserting the file is present, so a `null` can only come from judging
 * the contents, never from the missing-file branch.
 */
function readStagedContents(pidFile: PidFile, contents: string | Buffer): number | null
{
    mkdirSync(dirname(pidFile.path), { recursive: true });
    writeFileSync(pidFile.path, contents);
    expect(existsSync(pidFile.path)).toBe(true);

    return pidFile.read();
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

beforeEach(() =>
{
    tempRootPath = mkdtempSync(joinPath(tmpdir(), "voltis-pid-file-base-"));
});

afterEach(() =>
{
    rmSync(tempRootPath, { recursive: true, force: true });
});

describe("PidFile at any path", () =>
{
    test("the path is exactly the one it was constructed with, with no directory layout of its own added", () =>
    {
        const absolutePath = joinPath(tempRootPath, "custom", "instance.lock");

        expect(new PidFile(absolutePath).path).toBe(absolutePath);
    });

    test("a write creates every missing parent directory of an arbitrary path, and the pid reads back", () =>
    {
        const pidFile = pidFileAt("one", "two", "three", "queue.pid");

        pidFile.write(31_337);

        expect(readFileSync(pidFile.path, "utf-8")).toBe("31337\n");
        expect(pidFile.read()).toBe(31_337);
    });

    test("a path with spaces and an emoji round-trips the pid, since the path is handed to the filesystem as UTF-8", () =>
    {
        const pidFile = pidFileAt("app \u{1F642}", "lock file.pid");

        pidFile.write(4242);

        expect(existsSync(pidFile.path)).toBe(true);
        expect(pidFile.read()).toBe(4242);
    });

    test("two pid files in one directory are independent locks: removing one leaves the other's pid in place", () =>
    {
        const serverLock = pidFileAt("framework", "server.pid");
        const queueLock = pidFileAt("framework", "queue.pid");

        serverLock.write(1111);
        queueLock.write(2222);
        serverLock.remove();

        expect(serverLock.read()).toBeNull();
        expect(queueLock.read()).toBe(2222);
    });
});

describe("PidFile.write refuses anything that is not a process id", () =>
{
    // Regression: write() recorded any number it was given, so a lock could
    // name 0 or -1, which `kill $(cat file)` reads as a process group.
    test.each([
        ["0, which kill reads as the caller's own process group", 0],
        ["-1, which kill reads as every process the caller may signal", -1],
        ["a negative pid, which kill reads as a process group", -4242],
        ["-0", -0],
        ["a fraction", 1.5],
        ["NaN", Number.NaN],
        ["Infinity", Number.POSITIVE_INFINITY],
        ["2^53, past the safe integers", 2 ** 53],
    ])("regression: %s is refused with a RangeError naming it, and no file is written", (_, pid) =>
    {
        const pidFile = pidFileAt("framework", "lock.pid");

        expect(() => pidFile.write(pid)).toThrow(RangeError);
        expect(() => pidFile.write(pid)).toThrow(`A pid file records a process id, a whole number from 1 to 9007199254740991, got ${pid}.`);
        expect(existsSync(dirname(pidFile.path))).toBe(false);
    });

    test("1 and the largest safe integer, the edges of the domain, are written", () =>
    {
        const pidFile = pidFileAt("lock.pid");

        pidFile.write(1);
        expect(pidFile.read()).toBe(1);

        pidFile.write(Number.MAX_SAFE_INTEGER);
        expect(pidFile.read()).toBe(Number.MAX_SAFE_INTEGER);
    });
});

describe("PidFile.write and PidFile.remove are idempotent", () =>
{
    test("writing the same pid twice leaves the file byte-identical, so a repeated write never appends a second line", () =>
    {
        const pidFile = pidFileAt("lock.pid");

        pidFile.write(4242);
        pidFile.write(4242);

        expect(readFileSync(pidFile.path, "utf-8")).toBe("4242\n");
    });

    test("a write over a hand-edited file replaces it whole, leaving none of the old bytes behind", () =>
    {
        const pidFile = pidFileAt("lock.pid");

        readStagedContents(pidFile, "99999 left by an editor, with a long tail of text\n");
        pidFile.write(7);

        expect(readFileSync(pidFile.path, "utf-8")).toBe("7\n");
    });

    test("removing a pid file whose parent directory was never created is a no-op", () =>
    {
        const pidFile = pidFileAt("never", "created", "lock.pid");

        expect(() => pidFile.remove()).not.toThrow();
        expect(existsSync(dirname(pidFile.path))).toBe(false);
    });
});

describe("PidFile.read — the pid's domain edges", () =>
{
    test("the largest safe integer, 9007199254740991, reads back, since the bound is the safe-integer range and nothing tighter", () =>
    {
        expect(readStagedContents(pidFileAt("lock.pid"), "9007199254740991")).toBe(Number.MAX_SAFE_INTEGER);
    });

    test("2^53, 9007199254740992, reads as null: one past the safe range, where an integer can no longer be told from its neighbour", () =>
    {
        // Sixteen digits, positive, and passing the digits-only shape, so
        // only the safe-integer bound can be what rejects it.
        expect(readStagedContents(pidFileAt("lock.pid"), "9007199254740992")).toBeNull();
    });

    test("leading zeros are read as a decimal pid, never as octal: \"007\" is pid 7 and \"010\" is pid 10, as `kill $(cat file)` reads them", () =>
    {
        expect(readStagedContents(pidFileAt("a.pid"), "007")).toBe(7);
        expect(readStagedContents(pidFileAt("b.pid"), "010")).toBe(10);
    });

    test("\"00\" reads as null: all digits, so only the positive-pid bound can be what rejects it", () =>
    {
        expect(readStagedContents(pidFileAt("lock.pid"), "00")).toBeNull();
    });

    test("\"-0\" reads as null: the minus sign fails the digits-only shape before negative zero could pass for zero", () =>
    {
        expect(readStagedContents(pidFileAt("lock.pid"), "-0")).toBeNull();
    });

    test("\"+42\" reads as null: `Number()` would read it as 42, so only the digits-only shape can be what rejects it", () =>
    {
        expect(Number("+42")).toBe(42);
        expect(readStagedContents(pidFileAt("lock.pid"), "+42")).toBeNull();
    });
});

describe("PidFile.read — whitespace an editor or another platform adds around the pid", () =>
{
    const toleratedContents: ReadonlyArray<readonly [description: string, contents: string]> = [
        ["a tab on each side", "\t4242\t"],
        ["a Windows line ending", "4242\r\n"],
        ["a leading byte order mark, as some editors write", `${BYTE_ORDER_MARK}4242\n`],
        ["a leading no-break space", `${NO_BREAK_SPACE}4242`],
    ];

    for (const [description, contents] of toleratedContents)
    {
        test(`the pid inside ${description} still reads, since trimming strips Unicode whitespace from both edges`, () =>
        {
            expect(readStagedContents(pidFileAt("lock.pid"), contents)).toBe(4242);
        });
    }

    test("a file holding only whitespace reads as null: nothing is left after the trim for the shape check to accept", () =>
    {
        expect(readStagedContents(pidFileAt("lock.pid"), " \t\r\n ")).toBeNull();
    });
});

describe("PidFile.read — contents no real pid file holds each read as null", () =>
{
    const implausibleContents: ReadonlyArray<readonly [description: string, contents: string | Buffer]> = [
        ["a trailing NUL, as a zero-padded or half-written file leaves, which trimming does not strip", `4242${NUL}`],
        ["two pids on two lines, as two writers appending would leave", "4242\n4343\n"],
        ["Arabic-Indic digits, which are digits to Unicode but not to `kill`", ARABIC_INDIC_FORTY_TWO],
        ["fullwidth digits", FULLWIDTH_FORTY_TWO],
        ["a lone surrogate between two digits", `4${LONE_HIGH_SURROGATE}2`],
        ["an emoji after the digits", "4242\u{1F642}"],
        ["bytes that are not valid UTF-8, which the fatal decoder refuses", Buffer.from([0x34, 0xFF, 0x32])],
        ["a pid cut short by a two-byte character's first byte", Buffer.from([0x34, 0x32, 0xC3])],
    ];

    for (const [description, contents] of implausibleContents)
    {
        test(`${description} reads as null`, () =>
        {
            expect(readStagedContents(pidFileAt("lock.pid"), contents)).toBeNull();
        });
    }
});

describe("PidFile — the wrong kind of entry at the path fails loud", () =>
{
    test("a write onto a directory at the path throws EISDIR and leaves the directory as it was", () =>
    {
        const pidFile = pidFileAt("lock.pid");

        mkdirSync(pidFile.path);

        expect(thrownBy(() => pidFile.write(4242)).code).toBe("EISDIR");
        expect(statSync(pidFile.path).isDirectory()).toBe(true);
    });

    test("a remove never removes a directory at the path as if it were the lock: it throws, and the directory and its contents stay", () =>
    {
        const pidFile = pidFileAt("lock.pid");

        mkdirSync(pidFile.path);
        writeFileSync(joinPath(pidFile.path, "inside.txt"), "kept\n", "utf-8");

        // The removal is forced but never recursive, so a directory is
        // refused rather than deleted with everything in it.
        expect(thrownBy(() => pidFile.remove()).code).toBe("ERR_FS_EISDIR");
        expect(readFileSync(joinPath(pidFile.path, "inside.txt"), "utf-8")).toBe("kept\n");
    });

    test("a read under a regular file where a directory should be rethrows ENOTDIR, since only a missing file (ENOENT) means no instance", () =>
    {
        writeFileSync(joinPath(tempRootPath, "framework"), "a file, not a directory\n", "utf-8");

        const pidFile = pidFileAt("framework", "queue.pid");

        expect(thrownBy(() => pidFile.read()).code).toBe("ENOTDIR");
    });

    test("a write under a regular file where a directory should be throws, rather than recording a lock no reader could find", () =>
    {
        writeFileSync(joinPath(tempRootPath, "framework"), "a file, not a directory\n", "utf-8");

        const pidFile = pidFileAt("framework", "queue.pid");

        expect(() => pidFile.write(4242)).toThrow();
        expect(readFileSync(joinPath(tempRootPath, "framework"), "utf-8")).toBe("a file, not a directory\n");
    });
});
