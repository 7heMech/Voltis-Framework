import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join as joinPath } from "node:path";
import { ServerPidFile } from "#voltis/modules/Server/Instance/ServerPidFile";

/**
 * `ServerPidFile` is the single-instance lock: a plain-integer pid file at
 * `storage/framework/server.pid`. Its contract has three legs — the written
 * form must stay Unix-tool friendly (`kill $(cat server.pid)`), a read must
 * never trust implausible contents (a crashed writer or a hand-edited file
 * yields `null`, not a bogus pid), and removal must be idempotent because
 * both the settled-shutdown path and a stale-lock sweep may race to it.
 *
 * Everything here runs against a per-test temp root — the class derives its
 * own `storage/framework/` path beneath whatever base it is given.
 */

let tempBasePath: string;
let pidFile: ServerPidFile;

/**
 * Plant raw bytes at the pid file's own path, creating the parent
 * directories the same way a real writer would. Used to stage the
 * implausible-contents cases that `write()` itself can never produce.
 */
function writeRawPidFileContents(contents: string): void
{
    mkdirSync(dirname(pidFile.path), { recursive: true });
    writeFileSync(pidFile.path, contents, "utf-8");
}

/**
 * Stage raw contents, then assert the file is genuinely present before
 * reading — so a `null` can only come from content validation, never from
 * the missing-file branch.
 */
function readStagedContents(contents: string): number | null
{
    writeRawPidFileContents(contents);
    expect(existsSync(pidFile.path)).toBe(true);

    return pidFile.read();
}

beforeEach(() =>
{
    tempBasePath = mkdtempSync(joinPath(tmpdir(), "voltis-pid-file-test-"));
    pidFile = new ServerPidFile(tempBasePath);
});

afterEach(() =>
{
    rmSync(tempBasePath, { recursive: true, force: true });
});

describe("ServerPidFile path — where the lock lives", () =>
{
    test("path composes <base>/storage/framework/server.pid from the base path it was constructed with", () =>
    {
        expect(pidFile.path).toBe(joinPath(tempBasePath, "storage", "framework", "server.pid"));
    });
});

describe("ServerPidFile.write — recording the lock", () =>
{
    test("write creates the storage/framework directories itself when the base path is bare", () =>
    {
        expect(existsSync(joinPath(tempBasePath, "storage"))).toBe(false);

        pidFile.write(4242);

        expect(existsSync(pidFile.path)).toBe(true);
    });

    test("the written file is exactly the integer plus a trailing newline — the cat-then-kill shell contract", () =>
    {
        pidFile.write(4242);

        expect(readFileSync(pidFile.path, "utf-8")).toBe("4242\n");
    });

    test("a write and a read round-trip the pid unchanged", () =>
    {
        pidFile.write(54321);

        expect(pidFile.read()).toBe(54321);
    });

    test("a second write replaces the recorded pid — the newest writer owns the lock", () =>
    {
        pidFile.write(1111);
        pidFile.write(2222);

        expect(pidFile.read()).toBe(2222);
    });
});

describe("ServerPidFile.read — contents that are not a plausible pid each read as null", () =>
{
    test("a missing file reads as null — absence is a normal no-instance answer, not an error", () =>
    {
        expect(existsSync(pidFile.path)).toBe(false);
        expect(pidFile.read()).toBeNull();
    });

    test("non-numeric contents (\"abc\") read as null — the digits-only shape check rejects them", () =>
    {
        expect(readStagedContents("abc")).toBeNull();
    });

    test("an empty file reads as null — nothing survives the trim to match the digits-only shape", () =>
    {
        expect(readStagedContents("")).toBeNull();
    });

    test("interior whitespace (\"12 34\") reads as null — trimming only strips the edges, so the shape check still sees the gap", () =>
    {
        expect(readStagedContents("12 34")).toBeNull();
    });

    test("a negative number (\"-5\") reads as null — a minus sign is not a digit, so the shape check rejects it", () =>
    {
        expect(readStagedContents("-5")).toBeNull();
    });

    test("zero (\"0\") reads as null — it passes the digits-only shape, so only the positive-pid bound can be what rejects it", () =>
    {
        expect(readStagedContents("0")).toBeNull();
    });

    test("a decimal (\"3.14\") reads as null — the dot fails the digits-only shape", () =>
    {
        expect(readStagedContents("3.14")).toBeNull();
    });

    test("an all-digits value beyond safe-integer range (\"99999999999999999999\") reads as null — only the safe-integer bound can be what rejects it", () =>
    {
        // Twenty digits: passes the digits-only shape, is positive, but
        // Number() lands on 1e20 where integer precision is already lost —
        // no real OS pid, and not a value to hand to process.kill.
        expect(readStagedContents("99999999999999999999")).toBeNull();
    });

    test("hex notation (\"0x1A\") reads as null — Number() would happily parse it to 26, so only the digits-only shape can be what rejects it", () =>
    {
        expect(readStagedContents("0x1A")).toBeNull();
    });

    test("exponent notation (\"1e3\") reads as null — Number() would parse it to 1000, so only the digits-only shape can be what rejects it", () =>
    {
        expect(readStagedContents("1e3")).toBeNull();
    });

    test("surrounding whitespace is tolerated — the pid inside \"  907\\n  \" still reads", () =>
    {
        expect(readStagedContents("  907\n  ")).toBe(907);
    });
});

describe("ServerPidFile.read — failures other than absence fail loud", () =>
{
    test("an unreadable lock rethrows the filesystem error instead of null-ing past the guard — a directory squatting on the path surfaces as EISDIR", () =>
    {
        mkdirSync(pidFile.path, { recursive: true });

        let caughtError: unknown = null;

        try
        {
            pidFile.read();
        }
        catch (readError)
        {
            caughtError = readError;
        }

        // The errno pins the rethrow branch: only a non-ENOENT read failure
        // escapes, and it escapes unwrapped.
        expect((caughtError as NodeJS.ErrnoException | null)?.code).toBe("EISDIR");
    });
});

describe("ServerPidFile.remove — idempotent lock removal", () =>
{
    test("removing an absent file is a no-op — no throw, still absent", () =>
    {
        expect(existsSync(pidFile.path)).toBe(false);
        expect(() => pidFile.remove()).not.toThrow();
        expect(existsSync(pidFile.path)).toBe(false);
    });

    test("removing a written lock deletes it, and a subsequent read reports no instance", () =>
    {
        pidFile.write(4242);
        expect(existsSync(pidFile.path)).toBe(true);

        pidFile.remove();

        expect(existsSync(pidFile.path)).toBe(false);
        expect(pidFile.read()).toBeNull();
    });

    test("removing twice in a row is stable — the second removal finds nothing and stays silent", () =>
    {
        pidFile.write(4242);

        pidFile.remove();

        expect(() => pidFile.remove()).not.toThrow();
        expect(existsSync(pidFile.path)).toBe(false);
    });
});
