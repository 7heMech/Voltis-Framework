import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join as joinPath } from "node:path";

import { CaptureLog } from "@voltis/modules/Console/ServerControl/CaptureLog";
import { ServerCaptureLog } from "@voltis/modules/Console/ServerControl/ServerCaptureLog";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { SystemClock } from "@voltis/modules/DateTime/SystemClock";
import { WorkerSlotState } from "@voltis/modules/Queue/Enums/WorkerSlotState";
import { QueueInstanceFileError } from "@voltis/modules/Queue/Errors/QueueInstanceFileError";
import { QueueCaptureLog } from "@voltis/modules/Queue/Supervisor/QueueCaptureLog";
import { QueuePidFile } from "@voltis/modules/Queue/Supervisor/QueuePidFile";
import { QueueStatusFile } from "@voltis/modules/Queue/Supervisor/QueueStatusFile";
import type { QueueStatusFileReading } from "@voltis/modules/Queue/Supervisor/Types/QueueStatusFileReading";
import type { QueueStatusSnapshot } from "@voltis/modules/Queue/Supervisor/Types/QueueStatusSnapshot";
import { InstanceHeartbeat } from "@voltis/modules/Server/Instance/InstanceHeartbeat";
import { PidFile } from "@voltis/modules/Server/Instance/PidFile";
import { ServerPidFile } from "@voltis/modules/Server/Instance/ServerPidFile";
import { ServerStatusFile } from "@voltis/modules/Server/Instance/ServerStatusFile";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { TestQueueSnapshots } from "@voltis/modules/Testing/Internal/Queue/TestQueueSnapshots";

/**
 * `QueueStatusFile` is what a running supervisor publishes about itself and
 * its workers, at `storage/framework/queue.status.json`. `queue:start` reads
 * it to know when every worker is taking jobs, `queue:stop` signals the
 * pids in it and waits its stop budget, and `queue:restart` starts the
 * recorded options again. The file is user-writable state another process
 * wrote, so a read judges every field to its domain and rebuilds the
 * snapshot from the judged fields alone. A read names what it found: no
 * file (`missing`), a file it refuses (`unreadable`, with the reason), or
 * the snapshot, since `queue:stop` takes a missing file for one its
 * supervisor removed, and must never take a file it cannot read for one.
 * Something other than a file at the path throws `QueueInstanceFileError`.
 *
 * Every refusal below changes exactly one field of a snapshot the round
 * trip proves valid, and pins that the reason names that field, so the
 * check on that field is the only one that can be refusing it. Strings
 * are judged as strings only and handed back as
 * written: what they say is judged where it is used (a heartbeat by
 * `InstanceHeartbeat`, an entry by the entry resolver), and a string is
 * sanitised where it is echoed to a terminal, by the command that echoes
 * it.
 *
 * The queue's pid file and capture log are the shared `PidFile` and
 * `CaptureLog` on the queue's own paths; their own blocks pin those
 * paths, that the files behave as their bases there, and that the lock
 * refuses what is not a file at its path as the status file does.
 */

const MAXIMUM_SAFE_INTEGER = 9_007_199_254_740_991;
const TIMER_CEILING_MS = 2_147_483_647;

/** The timer ceiling in whole seconds, the longest `--max-seconds` there is. */
const MAXIMUM_SECONDS = 2_147_483;

const unprivilegedTest = test.skipIf(process.getuid?.() === 0);

let basePath: string = "";
let statusFile: QueueStatusFile;

/**
 * A valid two-worker snapshot that sets every nullable field one way or
 * the other: slot 1 running with no exit yet, slot 2 failing after its
 * worker was SIGKILLed, waiting to restart.
 */
function twoWorkerSnapshot(): QueueStatusSnapshot
{
    return TestQueueSnapshots.of({
        entry: "/srv/app/main.ts",
        stopBudgetMs: 70_000,
        startOptions: {
            workers: 2,
            connection: "database",
            queues: "documents,emails",
            maxJobs: 500,
            maxSeconds: 3_600,
        },
        workers: [
            TestQueueSnapshots.worker(1),
            TestQueueSnapshots.worker(2, {
                pid: null,
                state: WorkerSlotState.Failing,
                restarts: 3,
                restartsAt: "2026-11-12T10:00:04.000Z",
                lastExit: { code: null, signal: "SIGKILL", at: "2026-11-12T10:00:00.000Z" },
            }),
        ],
    });
}

/** A plain, deep copy of the two-worker snapshot, for a case to change one field of. */
function stagedRecord(): Record<string, unknown>
{
    return structuredClone(twoWorkerSnapshot()) as unknown as Record<string, unknown>;
}

/** Stands for a field a case removes, where `undefined` would be a value JSON drops anyway. */
const MISSING: unique symbol = Symbol("missing");

/**
 * The two-worker snapshot with the field at `fieldPath` set to `value`,
 * or removed when `value` is `MISSING`.
 */
function withField(fieldPath: readonly (string | number)[], value: unknown): Record<string, unknown>
{
    const record = stagedRecord();
    let holder = record as Record<string | number, unknown>;

    for (const key of fieldPath.slice(0, -1))
    {
        holder = holder[key] as Record<string | number, unknown>;
    }

    const lastKey = fieldPath[fieldPath.length - 1]!;

    if (value === MISSING)
    {
        delete holder[lastKey];
    }
    else
    {
        holder[lastKey] = value;
    }

    return record;
}

/** Writes raw text at the status file's own path, for the shapes `write()` can never produce. */
function writeRawContents(contents: string): void
{
    mkdirSync(dirname(statusFile.path), { recursive: true });
    writeFileSync(statusFile.path, contents, "utf-8");
}

/** Writes raw bytes at the status file's own path, for bytes that are not UTF-8. */
function writeRawBytes(contents: Uint8Array): void
{
    mkdirSync(dirname(statusFile.path), { recursive: true });
    writeFileSync(statusFile.path, contents);
}

/**
 * Writes `record` as JSON and reads it back, having checked the file is
 * there, so a refusal can never be a missing file.
 */
function readStaged(record: unknown): QueueStatusFileReading
{
    writeRawContents(JSON.stringify(record));
    expect(existsSync(statusFile.path)).toBe(true);

    return statusFile.read();
}

/** The snapshot a reading holds, failing the case naming what it found instead. */
function snapshotIn(reading: QueueStatusFileReading): QueueStatusSnapshot
{
    if (reading.outcome !== "read")
    {
        throw new Error(`Expected the status file to read as a snapshot, got ${Bun.inspect(reading)}.`);
    }

    return reading.snapshot;
}

/** The reason a reading refused the file, failing the case when the file read, or was missing. */
function refusalReasonOf(reading: QueueStatusFileReading): string
{
    if (reading.outcome !== "unreadable")
    {
        throw new Error(`Expected the status file to be refused as unreadable, got ${Bun.inspect(reading)}.`);
    }

    return reading.reason;
}

/**
 * Pins that the file was refused for the field at `fieldPath`, and no
 * other: the reason names the field it judged.
 */
function expectRefusedAt(reading: QueueStatusFileReading, fieldPath: string): void
{
    expect(refusalReasonOf(reading)).toStartWith(`its '${fieldPath}' `);
}

/**
 * The two-worker snapshot with the field at `fieldPath` written as the raw
 * JSON token `rawToken`, such as `1e999` or `-0`, which `JSON.stringify`
 * cannot emit, read back.
 */
function readWithRawToken(fieldPath: readonly (string | number)[], rawToken: string): QueueStatusFileReading
{
    const placeholder = "RAW_TOKEN_PLACEHOLDER";
    const contents = JSON.stringify(withField(fieldPath, placeholder)).replace(`"${placeholder}"`, rawToken);

    writeRawContents(contents);

    return statusFile.read();
}

/** Makes a named pipe at `absolutePath`, as `mkfifo` does. */
function makeNamedPipe(absolutePath: string): void
{
    mkdirSync(dirname(absolutePath), { recursive: true });

    const made = Bun.spawnSync(["mkfifo", absolutePath]);

    expect(made.exitCode).toBe(0);
}

beforeEach(() =>
{
    // Snapshots are stamped on the framework clock, frozen so each case
    // builds the same snapshot.
    Clock.bind(new FrozenClock(Instant.fromIso("2026-11-12T10:00:00.000Z")));
    basePath = mkdtempSync(joinPath(tmpdir(), "voltis-queue-status-file-"));
    statusFile = new QueueStatusFile(basePath);
});

afterEach(() =>
{
    rmSync(basePath, { recursive: true, force: true });
    Clock.bind(new SystemClock());
});

describe("QueueStatusFile's path", () =>
{
    test("it is <base>/storage/framework/queue.status.json, beside the server's status file and never the same file", () =>
    {
        expect(statusFile.path).toBe(joinPath(basePath, "storage", "framework", "queue.status.json"));
        expect(statusFile.path).not.toBe(new ServerStatusFile(basePath).path);
    });
});

describe("QueueStatusFile.write() and read() round-trip a snapshot", () =>
{
    test("a written two-worker snapshot reads back equal, every nullable field null in one slot and set in the other", () =>
    {
        const snapshot = twoWorkerSnapshot();

        statusFile.write(snapshot);

        expect(statusFile.read()).toEqual({ outcome: "read", snapshot: snapshot });
    });

    test("a supervisor with one running worker and nothing named on queue:start reads back equal", () =>
    {
        const snapshot = TestQueueSnapshots.of();

        statusFile.write(snapshot);

        expect(statusFile.read()).toEqual({ outcome: "read", snapshot: snapshot });
    });

    test("write() creates storage/framework itself, under a bare app directory", () =>
    {
        expect(existsSync(joinPath(basePath, "storage"))).toBe(false);

        statusFile.write(twoWorkerSnapshot());

        expect(existsSync(statusFile.path)).toBe(true);
    });

    test("the file is the snapshot as indented JSON ending in a newline, so an operator can read it as it is", () =>
    {
        const snapshot = twoWorkerSnapshot();

        statusFile.write(snapshot);

        expect(readFileSync(statusFile.path, "utf-8")).toBe(`${JSON.stringify(snapshot, null, 4)}\n`);
    });

    test("a second write replaces the first, so a reader sees the latest heartbeat", () =>
    {
        statusFile.write(TestQueueSnapshots.of());

        const latest = twoWorkerSnapshot();

        statusFile.write(latest);

        expect(snapshotIn(statusFile.read())).toEqual(latest);
    });

    test("write() goes through a temporary file it renames into place, leaving none behind", () =>
    {
        statusFile.write(twoWorkerSnapshot());

        expect(existsSync(`${statusFile.path}.tmp`)).toBe(false);
    });

    test("a temporary file a crashed writer left behind is replaced by the next write and does not disturb the read", () =>
    {
        mkdirSync(dirname(statusFile.path), { recursive: true });
        writeFileSync(`${statusFile.path}.tmp`, "{ half a snapshot", "utf-8");

        const snapshot = twoWorkerSnapshot();

        statusFile.write(snapshot);

        expect(existsSync(`${statusFile.path}.tmp`)).toBe(false);
        expect(snapshotIn(statusFile.read())).toEqual(snapshot);
    });

    test("a lone surrogate in a string is written as a JSON escape, so the file stays valid UTF-8, and reads back the same", () =>
    {
        const snapshot = TestQueueSnapshots.of({ entry: "/srv/app/\ud800main.ts" });

        statusFile.write(snapshot);

        expect(readFileSync(statusFile.path, "utf-8")).toContain("\\ud800");
        expect(snapshotIn(statusFile.read()).entry).toBe("/srv/app/\ud800main.ts");
    });
});

describe("QueueStatusFile.remove()", () =>
{
    test("it deletes a written snapshot, after which a read finds the file missing", () =>
    {
        statusFile.write(twoWorkerSnapshot());

        statusFile.remove();

        expect(existsSync(statusFile.path)).toBe(false);
        expect(statusFile.read()).toEqual({ outcome: "missing" });
    });

    test("removing a file that is not there does nothing, as often as it is called", () =>
    {
        expect(() => statusFile.remove()).not.toThrow();
        expect(() => statusFile.remove()).not.toThrow();
        expect(existsSync(statusFile.path)).toBe(false);
    });
});

describe("QueueStatusFile.read() of a file that holds no snapshot", () =>
{
    test("a missing file reads as missing: no supervisor has written one, or it removed its own", () =>
    {
        expect(statusFile.read()).toEqual({ outcome: "missing" });
    });

    // Regression: a file that could not be read and a missing one both read
    // as null, so queue:stop took a corrupt status file for one its
    // supervisor removed after stopping its workers, and left them running.
    test("regression: an empty file, and one of whitespace only, read as unreadable, never as missing", () =>
    {
        writeRawContents("");
        expect(statusFile.read()).toEqual({ outcome: "unreadable", reason: "its contents are not valid JSON" });

        writeRawContents(" \n\t\n");
        expect(statusFile.read()).toEqual({ outcome: "unreadable", reason: "its contents are not valid JSON" });
    });

    test("half of a real snapshot, as a write torn by a full disk leaves it, is unreadable because it is not JSON", () =>
    {
        const contents = `${JSON.stringify(twoWorkerSnapshot(), null, 4)}\n`;

        writeRawContents(contents.slice(0, Math.floor(contents.length / 2)));

        expect(statusFile.read()).toEqual({ outcome: "unreadable", reason: "its contents are not valid JSON" });
    });

    test("text that is not JSON is unreadable, and the reason never quotes the file", () =>
    {
        writeRawContents("pid=424242\nstate=running\x1b[2J\n");

        expect(statusFile.read()).toEqual({ outcome: "unreadable", reason: "its contents are not valid JSON" });
    });

    test("JSON that is not an object is unreadable, even an array wrapping a valid snapshot", () =>
    {
        for (const contents of ["null", "424242", "\"running\"", "true", JSON.stringify([twoWorkerSnapshot()])])
        {
            writeRawContents(contents);

            expect(statusFile.read()).toEqual({ outcome: "unreadable", reason: "its contents are not a JSON object" });
        }
    });

    test("a field that is absent is refused as missing, and one that is there with the wrong value says what it must be", () =>
    {
        expect(refusalReasonOf(readStaged(withField(["stopBudgetMs"], MISSING)))).toBe("its 'stopBudgetMs' is missing");
        expect(refusalReasonOf(readStaged(withField(["stopBudgetMs"], 0)))).toBe(
            `its 'stopBudgetMs' must be a whole number of milliseconds from 1 to ${TIMER_CEILING_MS}`
        );
        expect(refusalReasonOf(readStaged(withField(["workers", 1, "state"], "crashed")))).toBe(
            "its 'workers[1].state' must be one of the worker states: starting, running, failing, stopping, stopped"
        );
    });
});

describe("QueueStatusFile.read() decodes the file's bytes as UTF-8, and refuses bytes that are not", () =>
{
    // Regression: the bytes were decoded leniently, so a byte that is not
    // UTF-8 became a replacement character, and the snapshot read as if the
    // supervisor had written it.
    test("regression: a byte that is not UTF-8 inside a field's text makes the file unreadable, rather than reading with a replacement character", () =>
    {
        const contents = Buffer.from(JSON.stringify(twoWorkerSnapshot()).replace("/srv/app/main.ts", "/srv/app/PLACEHOLDER.ts"), "utf8");
        const placeholderAt = contents.indexOf("PLACEHOLDER");

        // 0xFF never appears in UTF-8, and 0xC3 opens a two-byte character
        // that the next byte, plain ASCII, cannot finish.
        contents[placeholderAt] = 0xFF;
        contents[placeholderAt + 1] = 0xC3;
        writeRawBytes(contents);

        expect(statusFile.read()).toEqual({ outcome: "unreadable", reason: "its contents are not valid UTF-8" });
    });

    test("a leading byte order mark, as some editors write, is dropped, and the snapshot reads", () =>
    {
        writeRawBytes(Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(JSON.stringify(twoWorkerSnapshot()), "utf8")]));

        expect(snapshotIn(statusFile.read())).toEqual(twoWorkerSnapshot());
    });

    test("multi-byte characters written as UTF-8 read back as written", () =>
    {
        const snapshot = TestQueueSnapshots.of({ entry: "/srv/app/café/\u{1F680}/main.ts" });

        statusFile.write(snapshot);

        expect(snapshotIn(statusFile.read()).entry).toBe("/srv/app/café/\u{1F680}/main.ts");
    });
});

describe("QueueStatusFile at a path that holds something other than a file", () =>
{
    // Regression: a directory at the path failed every queue command with a
    // bare EISDIR that named no path and said nothing of what to do.
    test("regression: a directory at the path throws QueueInstanceFileError naming the path and that it holds a directory, never reading as missing", () =>
    {
        mkdirSync(statusFile.path, { recursive: true });

        const failure = FailureCapture.thrown(() => statusFile.read(), QueueInstanceFileError);

        expect([failure.file, failure.path, failure.problem]).toEqual(["status-file", statusFile.path, { problem: "not-a-file", found: "a directory" }]);
        expect(failure.message).toContain(`Remove what is at '${statusFile.path}'`);
    });

    test("a named pipe at the path is refused before it is read, so the read never blocks waiting for a writer", () =>
    {
        makeNamedPipe(statusFile.path);

        const failure = FailureCapture.thrown(() => statusFile.read(), QueueInstanceFileError);

        expect(failure.problem).toEqual({ problem: "not-a-file", found: "a named pipe" });
    });

    test("a symbolic link is judged by what it points at: one to a snapshot reads, one to a directory is refused, one to nothing reads as missing", () =>
    {
        const targetDirectory = joinPath(basePath, "elsewhere");

        mkdirSync(dirname(statusFile.path), { recursive: true });
        mkdirSync(targetDirectory, { recursive: true });
        new QueueStatusFile(targetDirectory).write(twoWorkerSnapshot());
        symlinkSync(new QueueStatusFile(targetDirectory).path, statusFile.path);

        expect(snapshotIn(statusFile.read())).toEqual(twoWorkerSnapshot());

        rmSync(statusFile.path);
        symlinkSync(targetDirectory, statusFile.path);
        expect(FailureCapture.thrown(() => statusFile.read(), QueueInstanceFileError).problem)
            .toEqual({ problem: "not-a-file", found: "a directory" });

        rmSync(statusFile.path);
        symlinkSync(joinPath(basePath, "nothing-here.json"), statusFile.path);
        expect(statusFile.read()).toEqual({ outcome: "missing" });
    });

    test("a regular file where storage/framework should be is a read failure naming the path, ENOTDIR as its reason", () =>
    {
        mkdirSync(joinPath(basePath, "storage"), { recursive: true });
        writeFileSync(joinPath(basePath, "storage", "framework"), "a file, not a directory\n", "utf-8");

        const failure = FailureCapture.thrown(() => statusFile.read(), QueueInstanceFileError);

        expect(failure.problem.problem).toBe("unreadable");
        expect(failure.message).toContain("ENOTDIR");
        expect(failure.path).toBe(statusFile.path);
    });

    unprivilegedTest("a file the process may not read throws QueueInstanceFileError with EACCES as its reason, rather than reading as missing", () =>
    {
        statusFile.write(twoWorkerSnapshot());
        chmodSync(statusFile.path, 0o000);

        try
        {
            const failure = FailureCapture.thrown(() => statusFile.read(), QueueInstanceFileError);

            expect(failure.problem.problem).toBe("unreadable");
            expect(failure.message).toContain("EACCES");
            expect((failure.cause as NodeJS.ErrnoException).code).toBe("EACCES");
        }
        finally
        {
            chmodSync(statusFile.path, 0o644);
        }
    });

    test("a write onto a directory at the path throws QueueInstanceFileError naming the path, rather than the rename's bare EISDIR", () =>
    {
        mkdirSync(statusFile.path, { recursive: true });

        const failure = FailureCapture.thrown(() => statusFile.write(twoWorkerSnapshot()), QueueInstanceFileError);

        expect(failure.problem).toEqual({ problem: "not-a-file", found: "a directory" });
    });

    test("assertPathHoldsAFileOrNothing() passes over nothing and over a file, and throws for a directory", () =>
    {
        expect(() => statusFile.assertPathHoldsAFileOrNothing()).not.toThrow();

        statusFile.write(twoWorkerSnapshot());
        expect(() => statusFile.assertPathHoldsAFileOrNothing()).not.toThrow();

        rmSync(statusFile.path);
        mkdirSync(statusFile.path);
        expect(FailureCapture.thrown(() => statusFile.assertPathHoldsAFileOrNothing(), QueueInstanceFileError).file).toBe("status-file");
    });
});

describe("QueueStatusFile.read() refuses the prototype-pollution shapes JSON can carry", () =>
{
    test("a __proto__ key at the top makes the file unreadable, saying why, and leaves Object.prototype alone", () =>
    {
        const contents = JSON.stringify(twoWorkerSnapshot()).replace(/^\{/, "{\"__proto__\":{\"polluted\":true},");

        writeRawContents(contents);

        expect(statusFile.read()).toEqual({
            outcome: "unreadable",
            reason: "it holds a '__proto__' key that could pollute object prototypes, so nothing in it is used",
        });
        expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
        expect(Object.hasOwn(Object.prototype, "polluted")).toBe(false);
    });

    test("a __proto__ key inside a worker slot makes the file unreadable too", () =>
    {
        const contents = JSON.stringify(twoWorkerSnapshot()).replace("{\"slot\":2,", "{\"__proto__\":{\"slot\":7},\"slot\":2,");

        expect(contents).toContain("__proto__");
        writeRawContents(contents);

        expect(refusalReasonOf(statusFile.read())).toContain("'__proto__' key");
    });

    test("a constructor key holding a prototype makes the file unreadable", () =>
    {
        expect(refusalReasonOf(readStaged({ ...stagedRecord(), constructor: { prototype: { polluted: true } } })))
            .toContain("'constructor' key");
    });

    test("a constructor key holding plain text is ordinary data: the snapshot reads, without it", () =>
    {
        const snapshot = snapshotIn(readStaged({ ...stagedRecord(), constructor: "QueueSupervisor" }));

        expect(snapshot).toEqual(twoWorkerSnapshot());
        expect(Object.hasOwn(snapshot, "constructor")).toBe(false);
    });
});

describe("QueueStatusFile.read() rebuilds the snapshot from the judged fields alone", () =>
{
    test("keys outside the contract, at every level of the snapshot, never reach the reader", () =>
    {
        const record = stagedRecord();
        const startOptions = record["startOptions"] as Record<string, unknown>;
        const workers = record["workers"] as Record<string, unknown>[];

        record["command"] = "rm -rf /";
        startOptions["extraFlag"] = "--force";
        workers[0]!["note"] = "planted";
        workers[1]!["note"] = "planted";
        (workers[1]!["lastExit"] as Record<string, unknown>)["core"] = "dumped";

        const snapshot = snapshotIn(readStaged(record));

        expect(snapshot).toEqual(twoWorkerSnapshot());
        expect(Object.keys(snapshot)).toEqual([
            "pid",
            "startedAt",
            "heartbeatAt",
            "entry",
            "stopBudgetMs",
            "startOptions",
            "workers",
        ]);
        expect(Object.keys(snapshot.startOptions)).toEqual(["workers", "connection", "queues", "maxJobs", "maxSeconds"]);
        expect(Object.keys(snapshot.workers[0]!)).toEqual(["slot", "pid", "state", "restarts", "restartsAt", "lastExit"]);
        expect(Object.keys(snapshot.workers[1]!.lastExit!)).toEqual(["code", "signal", "at"]);
    });
});

describe("QueueStatusFile.read() judges the supervisor's pid, which queue:stop signals", () =>
{
    test("the edges of the pid's domain, 1 and the largest safe integer, read", () =>
    {
        expect(snapshotIn(readStaged(withField(["pid"], 1))).pid).toBe(1);
        expect(snapshotIn(readStaged(withField(["pid"], MAXIMUM_SAFE_INTEGER))).pid).toBe(MAXIMUM_SAFE_INTEGER);
    });

    test("pid 0 and negative pids are refused: kill(2) would read them as a process group to signal", () =>
    {
        for (const pid of [0, -1, -424_242])
        {
            expectRefusedAt(readStaged(withField(["pid"], pid)), "pid");
        }

        expectRefusedAt(readWithRawToken(["pid"], "-0"), "pid");
    });

    test("a fractional pid, one past the safe integers, and an infinite one are refused", () =>
    {
        for (const pid of [1.5, 2 ** 53, 1e21])
        {
            expectRefusedAt(readStaged(withField(["pid"], pid)), "pid");
        }

        // JSON.parse turns 1e999 into Infinity, the one way a file carries it.
        expectRefusedAt(readWithRawToken(["pid"], "1e999"), "pid");
    });

    test("a missing pid, a null one and a pid written as text are refused", () =>
    {
        for (const pid of [MISSING, null, "424242", true])
        {
            expectRefusedAt(readStaged(withField(["pid"], pid)), "pid");
        }
    });
});

describe("QueueStatusFile.read() judges the supervisor's stop budget, which queue:stop waits", () =>
{
    test("the edges of the budget's domain, 1 ms and the timer ceiling, read", () =>
    {
        expect(snapshotIn(readStaged(withField(["stopBudgetMs"], 1))).stopBudgetMs).toBe(1);
        expect(snapshotIn(readStaged(withField(["stopBudgetMs"], TIMER_CEILING_MS))).stopBudgetMs).toBe(TIMER_CEILING_MS);
    });

    test("a budget past its maximum is refused, so queue:stop never waits a time no timer can arm", () =>
    {
        expectRefusedAt(readStaged(withField(["stopBudgetMs"], TIMER_CEILING_MS + 1)), "stopBudgetMs");
        expectRefusedAt(readStaged(withField(["stopBudgetMs"], 1e21)), "stopBudgetMs");
        expectRefusedAt(readWithRawToken(["stopBudgetMs"], "1e999"), "stopBudgetMs");
    });

    test("a budget of 0, below it, or a fraction of a millisecond is refused", () =>
    {
        for (const stopBudgetMs of [0, -1, -70_000, 0.5, 70_000.5])
        {
            expectRefusedAt(readStaged(withField(["stopBudgetMs"], stopBudgetMs)), "stopBudgetMs");
        }

        expectRefusedAt(readWithRawToken(["stopBudgetMs"], "-0"), "stopBudgetMs");
    });

    test("a missing budget, a null one and a budget written as text are refused", () =>
    {
        for (const stopBudgetMs of [MISSING, null, "70000"])
        {
            expectRefusedAt(readStaged(withField(["stopBudgetMs"], stopBudgetMs)), "stopBudgetMs");
        }
    });
});

describe("QueueStatusFile.read() judges the supervisor's strings as strings, and hands them back as written", () =>
{
    test("startedAt, heartbeatAt and entry are each refused when missing, null, a number or an object", () =>
    {
        for (const fieldName of ["startedAt", "heartbeatAt", "entry"])
        {
            for (const value of [MISSING, null, 1_762_941_600_000, { iso: "2026-11-12T10:00:00.000Z" }, ["main.ts"]])
            {
                expectRefusedAt(readStaged(withField([fieldName], value)), fieldName);
            }
        }
    });

    test("control characters, a lone surrogate, emoji and combining marks are kept as written, for the echo to sanitise", () =>
    {
        const writtenEntry = "/srv/app/\x1b]0;owned\x07\x1b[2J\x00\ud800\u{1F680}e\u0301/main.ts";
        const snapshot = snapshotIn(readStaged(withField(["entry"], writtenEntry)));

        expect(snapshot.entry).toBe(writtenEntry);
        expect(snapshot.entry.length).toBe(writtenEntry.length);
    });

    test("an empty entry reads: the entry resolver judges an entry when queue:restart uses it", () =>
    {
        expect(snapshotIn(readStaged(withField(["entry"], ""))).entry).toBe("");
    });

    test("a heartbeat that is not a time reads, and InstanceHeartbeat, which judges it where it is used, takes it as proving nothing", () =>
    {
        const snapshot = snapshotIn(readStaged(withField(["heartbeatAt"], "not a time")));

        expect(snapshot.heartbeatAt).toBe("not a time");
        expect(InstanceHeartbeat.isFresh(snapshot.heartbeatAt, 40_000)).toBe(false);
    });
});

describe("QueueStatusFile.read() judges the recorded start options, which queue:restart starts again", () =>
{
    test("start options that are missing, null, an array or text are refused", () =>
    {
        for (const startOptions of [MISSING, null, [2], "--workers=2"])
        {
            expectRefusedAt(readStaged(withField(["startOptions"], startOptions)), "startOptions");
        }
    });

    test("a worker count of 0, below it, a fraction, past the safe integers, or as text is refused", () =>
    {
        for (const workers of [0, -1, 1.5, 2 ** 53, "2", null, MISSING])
        {
            expectRefusedAt(readStaged(withField(["startOptions", "workers"], workers)), "startOptions.workers");
        }
    });

    test("a supervisor recording no workers at all is refused, even with an empty slot list that matches the count", () =>
    {
        // The slot count matches here, so only the worker count's own floor
        // of 1 refuses it: queue:start never runs a supervisor of no workers.
        const record = withField(["startOptions", "workers"], 0);

        record["workers"] = [];

        expectRefusedAt(readStaged(record), "startOptions.workers");
    });

    test("the connection and the queue list each read as null or as text, and are refused as anything else", () =>
    {
        for (const fieldName of ["connection", "queues"] as const)
        {
            expect(snapshotIn(readStaged(withField(["startOptions", fieldName], null))).startOptions[fieldName]).toBeNull();
            expect(snapshotIn(readStaged(withField(["startOptions", fieldName], "\x1b[31mred"))).startOptions[fieldName]).toBe("\x1b[31mred");

            for (const value of [MISSING, 1, true, ["documents"], { name: "database" }])
            {
                expectRefusedAt(readStaged(withField(["startOptions", fieldName], value)), `startOptions.${fieldName}`);
            }
        }
    });

    test("--max-jobs reads as null or from 1 to the largest safe integer, and is refused outside that", () =>
    {
        expect(snapshotIn(readStaged(withField(["startOptions", "maxJobs"], null))).startOptions.maxJobs).toBeNull();
        expect(snapshotIn(readStaged(withField(["startOptions", "maxJobs"], 1))).startOptions.maxJobs).toBe(1);
        expect(snapshotIn(readStaged(withField(["startOptions", "maxJobs"], MAXIMUM_SAFE_INTEGER))).startOptions.maxJobs)
            .toBe(MAXIMUM_SAFE_INTEGER);

        for (const maxJobs of [0, -1, 1.5, 2 ** 53, "500", MISSING])
        {
            expectRefusedAt(readStaged(withField(["startOptions", "maxJobs"], maxJobs)), "startOptions.maxJobs");
        }
    });

    test("--max-seconds reads as null or from 1 to the timer ceiling in whole seconds, and is refused one second past it", () =>
    {
        expect(snapshotIn(readStaged(withField(["startOptions", "maxSeconds"], null))).startOptions.maxSeconds).toBeNull();
        expect(snapshotIn(readStaged(withField(["startOptions", "maxSeconds"], 1))).startOptions.maxSeconds).toBe(1);
        expect(snapshotIn(readStaged(withField(["startOptions", "maxSeconds"], MAXIMUM_SECONDS))).startOptions.maxSeconds)
            .toBe(MAXIMUM_SECONDS);

        for (const maxSeconds of [MAXIMUM_SECONDS + 1, 0, -1, 1.5, "3600", MISSING])
        {
            expectRefusedAt(readStaged(withField(["startOptions", "maxSeconds"], maxSeconds)), "startOptions.maxSeconds");
        }
    });
});

describe("QueueStatusFile.read() judges the worker slots, one per worker queue:start was asked for, in order", () =>
{
    test("a slot list shorter or longer than the recorded worker count, or an empty one, is refused", () =>
    {
        const workers = stagedRecord()["workers"] as unknown[];

        expectRefusedAt(readStaged(withField(["workers"], workers.slice(0, 1))), "workers");
        expectRefusedAt(readStaged(withField(["workers"], [...workers, { ...(workers[1] as object), slot: 3 }])), "workers");
        expectRefusedAt(readStaged(withField(["workers"], [])), "workers");
    });

    test("slots that are missing, or not an array, are refused", () =>
    {
        for (const workers of [MISSING, null, "1,2", { 0: TestQueueSnapshots.worker(1), 1: TestQueueSnapshots.worker(2) }])
        {
            expectRefusedAt(readStaged(withField(["workers"], workers)), "workers");
        }
    });

    test("a slot that is not an object is refused", () =>
    {
        for (const slot of [null, "slot 2", 2, [2]])
        {
            expectRefusedAt(readStaged(withField(["workers", 1], slot)), "workers[1]");
        }
    });

    test("each slot must carry its own position from 1: slots out of order, repeated or numbered otherwise are refused", () =>
    {
        expectRefusedAt(readStaged(withField(["workers", 0, "slot"], 2)), "workers[0].slot");
        expectRefusedAt(readStaged(withField(["workers", 1, "slot"], 1)), "workers[1].slot");

        for (const slotNumber of [0, 3, 1.5, "2", null, MISSING])
        {
            expectRefusedAt(readStaged(withField(["workers", 1, "slot"], slotNumber)), "workers[1].slot");
        }
    });

    test("a slot's pid reads as null while it has no worker, and is refused at 0, below it, as a fraction or as text", () =>
    {
        expect(snapshotIn(readStaged(withField(["workers", 0, "pid"], null))).workers[0]!.pid).toBeNull();

        for (const pid of [0, -1, 1.5, 1e21, "525252", MISSING])
        {
            expectRefusedAt(readStaged(withField(["workers", 0, "pid"], pid)), "workers[0].pid");
        }
    });

    test("each of the five slot states reads", () =>
    {
        for (const state of Object.values(WorkerSlotState))
        {
            expect(snapshotIn(readStaged(withField(["workers", 0, "state"], state))).workers[0]!.state).toBe(state);
        }
    });

    test("a state that is not one of the five, in any spelling, is refused", () =>
    {
        for (const state of ["Running", "RUNNING", "running ", "", "crashed", null, 1, MISSING])
        {
            expectRefusedAt(readStaged(withField(["workers", 0, "state"], state)), "workers[0].state");
        }
    });

    test("a slot's restart count reads from 0, and is refused below it, as a fraction, past the safe integers or as text", () =>
    {
        expect(snapshotIn(readStaged(withField(["workers", 0, "restarts"], 0))).workers[0]!.restarts).toBe(0);
        expect(snapshotIn(readStaged(withField(["workers", 0, "restarts"], MAXIMUM_SAFE_INTEGER))).workers[0]!.restarts)
            .toBe(MAXIMUM_SAFE_INTEGER);

        for (const restarts of [-1, 1.5, 2 ** 53, "3", null, MISSING])
        {
            expectRefusedAt(readStaged(withField(["workers", 0, "restarts"], restarts)), "workers[0].restarts");
        }
    });

    test("a hand-written -0 restart count reads as zero", () =>
    {
        // JSON.stringify never writes -0, but JSON.parse reads it, and every
        // reader counts it as no restarts.
        const snapshot = snapshotIn(readWithRawToken(["workers", 0, "restarts"], "-0"));

        expect(snapshot.workers[0]!.restarts === 0).toBe(true);
        expect(String(snapshot.workers[0]!.restarts)).toBe("0");
    });

    test("when a failing slot restarts reads as null or as text, and is refused as anything else", () =>
    {
        expect(snapshotIn(readStaged(withField(["workers", 1, "restartsAt"], null))).workers[1]!.restartsAt).toBeNull();

        for (const restartsAt of [MISSING, 1_762_941_604_000, { at: "soon" }])
        {
            expectRefusedAt(readStaged(withField(["workers", 1, "restartsAt"], restartsAt)), "workers[1].restartsAt");
        }
    });
});

describe("QueueStatusFile.read() judges how a slot's last worker ended", () =>
{
    test("a slot whose worker has not ended reads its last exit as null, but a missing last exit is refused", () =>
    {
        expect(snapshotIn(readStaged(withField(["workers", 1, "lastExit"], null))).workers[1]!.lastExit).toBeNull();
        expectRefusedAt(readStaged(withField(["workers", 1, "lastExit"], MISSING)), "workers[1].lastExit");
    });

    test("a last exit that is not an object is refused, rather than read as no exit", () =>
    {
        for (const lastExit of ["SIGKILL", 1, [null, "SIGKILL"], true])
        {
            expectRefusedAt(readStaged(withField(["workers", 1, "lastExit"], lastExit)), "workers[1].lastExit");
        }
    });

    test("an exit code reads as null for a signal, and from 0 to 255, the codes a process can exit with", () =>
    {
        for (const code of [null, 0, 1, 255])
        {
            expect(snapshotIn(readStaged(withField(["workers", 1, "lastExit", "code"], code))).workers[1]!.lastExit!.code).toBe(code);
        }
    });

    test("an exit code past 255, below 0, a fraction, as text or missing is refused", () =>
    {
        for (const code of [256, -1, 1.5, "1", MISSING])
        {
            expectRefusedAt(readStaged(withField(["workers", 1, "lastExit", "code"], code)), "workers[1].lastExit.code");
        }
    });

    test("the signal reads as null or as text, and is refused as a number or when missing", () =>
    {
        expect(snapshotIn(readStaged(withField(["workers", 1, "lastExit", "signal"], null))).workers[1]!.lastExit!.signal).toBeNull();

        for (const signal of [9, MISSING, ["SIGKILL"]])
        {
            expectRefusedAt(readStaged(withField(["workers", 1, "lastExit", "signal"], signal)), "workers[1].lastExit.signal");
        }
    });

    test("when it ended is text, and is refused as null, a number or when missing", () =>
    {
        for (const at of [null, 1_762_941_600_000, MISSING])
        {
            expectRefusedAt(readStaged(withField(["workers", 1, "lastExit", "at"], at)), "workers[1].lastExit.at");
        }
    });
});

describe("QueuePidFile is the shared PidFile at storage/framework/queue.pid", () =>
{
    test("its path is the queue's own, never the server's, so a server and a queue run from one app directory at once", () =>
    {
        const pidFile = new QueuePidFile(basePath);

        expect(pidFile.path).toBe(joinPath(basePath, "storage", "framework", "queue.pid"));
        expect(pidFile.path).not.toBe(new ServerPidFile(basePath).path);
        expect(pidFile).toBeInstanceOf(PidFile);
        expect(QueuePidFile.displayName).toBe("QueuePidFile");
    });

    test("it writes the pid as plain text a shell can kill $(cat ...), creating storage/framework, and reads it back", () =>
    {
        const pidFile = new QueuePidFile(basePath);

        pidFile.write(424_242);

        expect(readFileSync(pidFile.path, "utf-8")).toBe("424242\n");
        expect(pidFile.read()).toBe(424_242);
    });

    test("it reads as null when missing or when what it holds is not a plausible pid", () =>
    {
        const pidFile = new QueuePidFile(basePath);

        expect(pidFile.read()).toBeNull();

        for (const contents of ["", "0\n", "-1\n", "12abc\n", "9007199254740993\n"])
        {
            mkdirSync(dirname(pidFile.path), { recursive: true });
            writeFileSync(pidFile.path, contents, "utf-8");

            expect(pidFile.read()).toBeNull();
        }
    });

    // Regression: a directory at the lock's path failed every queue command
    // with a bare EISDIR that named no path.
    test("regression: a directory at its path throws QueueInstanceFileError naming the lock and the path, never reading as no lock", () =>
    {
        const pidFile = new QueuePidFile(basePath);

        mkdirSync(pidFile.path, { recursive: true });

        const failure = FailureCapture.thrown(() => pidFile.read(), QueueInstanceFileError);

        expect([failure.file, failure.path, failure.problem]).toEqual(["lock", pidFile.path, { problem: "not-a-file", found: "a directory" }]);
        expect(FailureCapture.thrown(() => pidFile.assertPathHoldsAFileOrNothing(), QueueInstanceFileError).file).toBe("lock");
    });

    test("a named pipe at its path is refused before it is read, so the read never blocks", () =>
    {
        const pidFile = new QueuePidFile(basePath);

        makeNamedPipe(pidFile.path);

        expect(FailureCapture.thrown(() => pidFile.read(), QueueInstanceFileError).problem)
            .toEqual({ problem: "not-a-file", found: "a named pipe" });
    });

    test("a read failure other than absence, such as a file where storage/framework should be, is QueueInstanceFileError naming the lock, with the failure as its cause", () =>
    {
        const pidFile = new QueuePidFile(basePath);

        mkdirSync(joinPath(basePath, "storage"), { recursive: true });
        writeFileSync(joinPath(basePath, "storage", "framework"), "a file, not a directory\n", "utf-8");

        const failure = FailureCapture.thrown(() => pidFile.read(), QueueInstanceFileError);

        expect([failure.file, failure.problem.problem]).toEqual(["lock", "unreadable"]);
        expect((failure.cause as NodeJS.ErrnoException).code).toBe("ENOTDIR");
    });

    unprivilegedTest("a lock the process may not read throws QueueInstanceFileError naming the lock, with EACCES as its cause, rather than a bare EACCES", () =>
    {
        // The path itself is a file, so it passes the check made before the
        // read: only the read can fail, and the lock still names its path.
        const pidFile = new QueuePidFile(basePath);

        pidFile.write(424_242);
        chmodSync(pidFile.path, 0o000);

        try
        {
            const failure = FailureCapture.thrown(() => pidFile.read(), QueueInstanceFileError);

            expect([failure.file, failure.path, failure.problem.problem]).toEqual(["lock", pidFile.path, "unreadable"]);
            expect((failure.cause as NodeJS.ErrnoException).code).toBe("EACCES");
        }
        finally
        {
            chmodSync(pidFile.path, 0o644);
        }
    });

    test("assertPathHoldsAFileOrNothing() passes over a missing lock and a written one", () =>
    {
        const pidFile = new QueuePidFile(basePath);

        expect(() => pidFile.assertPathHoldsAFileOrNothing()).not.toThrow();

        pidFile.write(424_242);

        expect(() => pidFile.assertPathHoldsAFileOrNothing()).not.toThrow();
    });

    test("removing it is idempotent, and leaves the server's pid file alone", () =>
    {
        const queuePidFile = new QueuePidFile(basePath);
        const serverPidFile = new ServerPidFile(basePath);

        queuePidFile.write(424_242);
        serverPidFile.write(434_343);

        queuePidFile.remove();
        queuePidFile.remove();

        expect(queuePidFile.read()).toBeNull();
        expect(serverPidFile.read()).toBe(434_343);
    });
});

describe("QueueCaptureLog is the shared CaptureLog at storage/logs/queue-console.log", () =>
{
    test("its path is the queue's own, beside the app's logs and never the server's capture log", () =>
    {
        const captureLog = new QueueCaptureLog(basePath);

        expect(captureLog.path).toBe(joinPath(basePath, "storage", "logs", "queue-console.log"));
        expect(captureLog.path).not.toBe(new ServerCaptureLog(basePath).path);
        expect(captureLog).toBeInstanceOf(CaptureLog);
        expect(QueueCaptureLog.displayName).toBe("QueueCaptureLog");
    });

    test("it opens for appending, creating storage/logs, and tails only what was written since a size reading", () =>
    {
        const captureLog = new QueueCaptureLog(basePath);

        expect(captureLog.sizeNow()).toBe(0);

        const earlierRun = captureLog.openForAppend();

        writeSync(earlierRun, "an earlier start's output\n");
        closeSync(earlierRun);

        const sizeBeforeStart = captureLog.sizeNow();
        const thisRun = captureLog.openForAppend();

        writeSync(thisRun, "Worker 1 could not be started.\nqueue tables are missing\n");
        closeSync(thisRun);

        expect(sizeBeforeStart).toBe(Buffer.byteLength("an earlier start's output\n", "utf8"));
        expect(captureLog.tailFrom(sizeBeforeStart)).toBe("Worker 1 could not be started.\nqueue tables are missing");
        expect(existsSync(new ServerCaptureLog(basePath).path)).toBe(false);
    });
});
