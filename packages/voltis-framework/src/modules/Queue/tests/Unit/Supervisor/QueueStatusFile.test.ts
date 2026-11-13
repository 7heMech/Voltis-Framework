import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join as joinPath } from "node:path";

import { CaptureLog } from "@voltis/modules/Console/ServerControl/CaptureLog";
import { ServerCaptureLog } from "@voltis/modules/Console/ServerControl/ServerCaptureLog";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { SystemClock } from "@voltis/modules/DateTime/SystemClock";
import { WorkerSlotState } from "@voltis/modules/Queue/Enums/WorkerSlotState";
import { QueueCaptureLog } from "@voltis/modules/Queue/Supervisor/QueueCaptureLog";
import { QueuePidFile } from "@voltis/modules/Queue/Supervisor/QueuePidFile";
import { QueueStatusFile } from "@voltis/modules/Queue/Supervisor/QueueStatusFile";
import type { QueueStatusSnapshot } from "@voltis/modules/Queue/Supervisor/Types/QueueStatusSnapshot";
import { InstanceHeartbeat } from "@voltis/modules/Server/Instance/InstanceHeartbeat";
import { PidFile } from "@voltis/modules/Server/Instance/PidFile";
import { ServerPidFile } from "@voltis/modules/Server/Instance/ServerPidFile";
import { ServerStatusFile } from "@voltis/modules/Server/Instance/ServerStatusFile";
import { TestQueueSnapshots } from "@voltis/modules/Testing/Internal/Queue/TestQueueSnapshots";

/**
 * `QueueStatusFile` is what a running supervisor publishes about itself and
 * its workers, at `storage/framework/queue.status.json`. `queue:start` reads
 * it to know when every worker is taking jobs, `queue:stop` signals the
 * pids in it and waits its stop budget, and `queue:restart` starts the
 * recorded options again. The file is user-writable state another process
 * wrote, so a read judges every field to its domain and rebuilds the
 * snapshot from the judged fields alone; anything else reads as `null`,
 * which readers show as a status that is unavailable.
 *
 * Every refusal below changes exactly one field of a snapshot the round
 * trip proves valid, so the check on that field is the only one that can
 * be refusing it. Strings are judged as strings only and handed back as
 * written: what they say is judged where it is used (a heartbeat by
 * `InstanceHeartbeat`, an entry by the entry resolver), and a string is
 * sanitised where it is echoed to a terminal, by the command that echoes
 * it.
 *
 * The queue's pid file and capture log are the shared `PidFile` and
 * `CaptureLog` on the queue's own paths; their own blocks pin those
 * paths, and that the files behave as their bases there.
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

/**
 * Writes `record` as JSON and reads it back, having checked the file is
 * there, so a `null` cannot mean a missing file.
 */
function readStaged(record: unknown): QueueStatusSnapshot | null
{
    writeRawContents(JSON.stringify(record));
    expect(existsSync(statusFile.path)).toBe(true);

    return statusFile.read();
}

/**
 * The two-worker snapshot with the field at `fieldPath` written as the raw
 * JSON token `rawToken`, such as `1e999` or `-0`, which `JSON.stringify`
 * cannot emit, read back.
 */
function readWithRawToken(fieldPath: readonly (string | number)[], rawToken: string): QueueStatusSnapshot | null
{
    const placeholder = "RAW_TOKEN_PLACEHOLDER";
    const contents = JSON.stringify(withField(fieldPath, placeholder)).replace(`"${placeholder}"`, rawToken);

    writeRawContents(contents);

    return statusFile.read();
}

/** What a read threw, or `null` when it returned. */
function readFailure(): NodeJS.ErrnoException | null
{
    try
    {
        statusFile.read();
    }
    catch (readError)
    {
        return readError as NodeJS.ErrnoException;
    }

    return null;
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

        expect(statusFile.read()).toEqual(snapshot);
    });

    test("a supervisor with one running worker and nothing named on queue:start reads back equal", () =>
    {
        const snapshot = TestQueueSnapshots.of();

        statusFile.write(snapshot);

        expect(statusFile.read()).toEqual(snapshot);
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

        expect(statusFile.read()).toEqual(latest);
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
        expect(statusFile.read()).toEqual(snapshot);
    });

    test("a lone surrogate in a string is written as a JSON escape, so the file stays valid UTF-8, and reads back the same", () =>
    {
        const snapshot = TestQueueSnapshots.of({ entry: "/srv/app/\ud800main.ts" });

        statusFile.write(snapshot);

        expect(readFileSync(statusFile.path, "utf-8")).toContain("\\ud800");
        expect(statusFile.read()?.entry).toBe("/srv/app/\ud800main.ts");
    });
});

describe("QueueStatusFile.remove()", () =>
{
    test("it deletes a written snapshot, after which a read finds no supervisor", () =>
    {
        statusFile.write(twoWorkerSnapshot());

        statusFile.remove();

        expect(existsSync(statusFile.path)).toBe(false);
        expect(statusFile.read()).toBeNull();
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
    test("a missing file reads as null: no supervisor has written one, or it removed its own", () =>
    {
        expect(statusFile.read()).toBeNull();
    });

    test("an empty file, and one of whitespace only, read as null", () =>
    {
        writeRawContents("");
        expect(statusFile.read()).toBeNull();

        writeRawContents(" \n\t\n");
        expect(statusFile.read()).toBeNull();
    });

    test("half of a real snapshot, as a write torn by a full disk leaves it, reads as null", () =>
    {
        const contents = `${JSON.stringify(twoWorkerSnapshot(), null, 4)}\n`;

        writeRawContents(contents.slice(0, Math.floor(contents.length / 2)));

        expect(statusFile.read()).toBeNull();
    });

    test("text that is not JSON reads as null", () =>
    {
        writeRawContents("pid=424242\nstate=running\n");

        expect(statusFile.read()).toBeNull();
    });

    test("JSON that is not an object reads as null, even an array wrapping a valid snapshot", () =>
    {
        for (const contents of ["null", "424242", "\"running\"", "true", JSON.stringify([twoWorkerSnapshot()])])
        {
            writeRawContents(contents);

            expect(statusFile.read()).toBeNull();
        }
    });

    test("a directory at the path throws EISDIR, rather than reading as no status, which queue:stop takes as a supervisor that stopped its own workers", () =>
    {
        // A missing file is the one read failure that means no status: a
        // stopped supervisor removes its own. Any other must fail loud, or
        // queue:stop would leave the recorded workers alone.
        mkdirSync(statusFile.path, { recursive: true });

        expect(readFailure()?.code).toBe("EISDIR");
    });

    unprivilegedTest("a file the process may not read throws EACCES, rather than reading as no status", () =>
    {
        statusFile.write(twoWorkerSnapshot());
        chmodSync(statusFile.path, 0o000);

        try
        {
            expect(readFailure()?.code).toBe("EACCES");
        }
        finally
        {
            chmodSync(statusFile.path, 0o644);
        }
    });
});

describe("QueueStatusFile.read() refuses the prototype-pollution shapes JSON can carry", () =>
{
    test("a __proto__ key at the top makes the file unreadable, and leaves Object.prototype alone", () =>
    {
        const contents = JSON.stringify(twoWorkerSnapshot()).replace(/^\{/, "{\"__proto__\":{\"polluted\":true},");

        writeRawContents(contents);

        expect(statusFile.read()).toBeNull();
        expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
        expect(Object.hasOwn(Object.prototype, "polluted")).toBe(false);
    });

    test("a __proto__ key inside a worker slot makes the file unreadable too", () =>
    {
        const contents = JSON.stringify(twoWorkerSnapshot()).replace("{\"slot\":2,", "{\"__proto__\":{\"slot\":7},\"slot\":2,");

        expect(contents).toContain("__proto__");
        writeRawContents(contents);

        expect(statusFile.read()).toBeNull();
    });

    test("a constructor key holding a prototype makes the file unreadable", () =>
    {
        expect(readStaged({ ...stagedRecord(), constructor: { prototype: { polluted: true } } })).toBeNull();
    });

    test("a constructor key holding plain text is ordinary data: the snapshot reads, without it", () =>
    {
        const snapshot = readStaged({ ...stagedRecord(), constructor: "QueueSupervisor" });

        expect(snapshot).toEqual(twoWorkerSnapshot());
        expect(Object.hasOwn(snapshot ?? {}, "constructor")).toBe(false);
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

        const snapshot = readStaged(record);

        expect(snapshot).toEqual(twoWorkerSnapshot());
        expect(Object.keys(snapshot!)).toEqual([
            "pid",
            "startedAt",
            "heartbeatAt",
            "entry",
            "stopBudgetMs",
            "startOptions",
            "workers",
        ]);
        expect(Object.keys(snapshot!.startOptions)).toEqual(["workers", "connection", "queues", "maxJobs", "maxSeconds"]);
        expect(Object.keys(snapshot!.workers[0]!)).toEqual(["slot", "pid", "state", "restarts", "restartsAt", "lastExit"]);
        expect(Object.keys(snapshot!.workers[1]!.lastExit!)).toEqual(["code", "signal", "at"]);
    });
});

describe("QueueStatusFile.read() judges the supervisor's pid, which queue:stop signals", () =>
{
    test("the edges of the pid's domain, 1 and the largest safe integer, read", () =>
    {
        expect(readStaged(withField(["pid"], 1))?.pid).toBe(1);
        expect(readStaged(withField(["pid"], MAXIMUM_SAFE_INTEGER))?.pid).toBe(MAXIMUM_SAFE_INTEGER);
    });

    test("pid 0 and negative pids are refused: kill(2) would read them as a process group to signal", () =>
    {
        for (const pid of [0, -1, -424_242])
        {
            expect(readStaged(withField(["pid"], pid))).toBeNull();
        }

        expect(readWithRawToken(["pid"], "-0")).toBeNull();
    });

    test("a fractional pid, one past the safe integers, and an infinite one are refused", () =>
    {
        for (const pid of [1.5, 2 ** 53, 1e21])
        {
            expect(readStaged(withField(["pid"], pid))).toBeNull();
        }

        // JSON.parse turns 1e999 into Infinity, the one way a file carries it.
        expect(readWithRawToken(["pid"], "1e999")).toBeNull();
    });

    test("a missing pid, a null one and a pid written as text are refused", () =>
    {
        for (const pid of [MISSING, null, "424242", true])
        {
            expect(readStaged(withField(["pid"], pid))).toBeNull();
        }
    });
});

describe("QueueStatusFile.read() judges the supervisor's stop budget, which queue:stop waits", () =>
{
    test("the edges of the budget's domain, 1 ms and the timer ceiling, read", () =>
    {
        expect(readStaged(withField(["stopBudgetMs"], 1))?.stopBudgetMs).toBe(1);
        expect(readStaged(withField(["stopBudgetMs"], TIMER_CEILING_MS))?.stopBudgetMs).toBe(TIMER_CEILING_MS);
    });

    test("a budget past its maximum is refused, so queue:stop never waits a time no timer can arm", () =>
    {
        expect(readStaged(withField(["stopBudgetMs"], TIMER_CEILING_MS + 1))).toBeNull();
        expect(readStaged(withField(["stopBudgetMs"], 1e21))).toBeNull();
        expect(readWithRawToken(["stopBudgetMs"], "1e999")).toBeNull();
    });

    test("a budget of 0, below it, or a fraction of a millisecond is refused", () =>
    {
        for (const stopBudgetMs of [0, -1, -70_000, 0.5, 70_000.5])
        {
            expect(readStaged(withField(["stopBudgetMs"], stopBudgetMs))).toBeNull();
        }

        expect(readWithRawToken(["stopBudgetMs"], "-0")).toBeNull();
    });

    test("a missing budget, a null one and a budget written as text are refused", () =>
    {
        for (const stopBudgetMs of [MISSING, null, "70000"])
        {
            expect(readStaged(withField(["stopBudgetMs"], stopBudgetMs))).toBeNull();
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
                expect(readStaged(withField([fieldName], value))).toBeNull();
            }
        }
    });

    test("control characters, a lone surrogate, emoji and combining marks are kept as written, for the echo to sanitise", () =>
    {
        const writtenEntry = "/srv/app/\x1b]0;owned\x07\x1b[2J\x00\ud800\u{1F680}e\u0301/main.ts";
        const snapshot = readStaged(withField(["entry"], writtenEntry));

        expect(snapshot?.entry).toBe(writtenEntry);
        expect(snapshot?.entry.length).toBe(writtenEntry.length);
    });

    test("an empty entry reads: the entry resolver judges an entry when queue:restart uses it", () =>
    {
        expect(readStaged(withField(["entry"], ""))?.entry).toBe("");
    });

    test("a heartbeat that is not a time reads, and InstanceHeartbeat, which judges it where it is used, takes it as proving nothing", () =>
    {
        const snapshot = readStaged(withField(["heartbeatAt"], "not a time"));

        expect(snapshot?.heartbeatAt).toBe("not a time");
        expect(InstanceHeartbeat.isFresh(snapshot!.heartbeatAt, 40_000)).toBe(false);
    });
});

describe("QueueStatusFile.read() judges the recorded start options, which queue:restart starts again", () =>
{
    test("start options that are missing, null, an array or text are refused", () =>
    {
        for (const startOptions of [MISSING, null, [2], "--workers=2"])
        {
            expect(readStaged(withField(["startOptions"], startOptions))).toBeNull();
        }
    });

    test("a worker count of 0, below it, a fraction, past the safe integers, or as text is refused", () =>
    {
        for (const workers of [0, -1, 1.5, 2 ** 53, "2", null, MISSING])
        {
            expect(readStaged(withField(["startOptions", "workers"], workers))).toBeNull();
        }
    });

    test("a supervisor recording no workers at all is refused, even with an empty slot list that matches the count", () =>
    {
        // The slot count matches here, so only the worker count's own floor
        // of 1 refuses it: queue:start never runs a supervisor of no workers.
        const record = withField(["startOptions", "workers"], 0);

        record["workers"] = [];

        expect(readStaged(record)).toBeNull();
    });

    test("the connection and the queue list each read as null or as text, and are refused as anything else", () =>
    {
        for (const fieldName of ["connection", "queues"] as const)
        {
            expect(readStaged(withField(["startOptions", fieldName], null))?.startOptions[fieldName]).toBeNull();
            expect(readStaged(withField(["startOptions", fieldName], "\x1b[31mred"))?.startOptions[fieldName]).toBe("\x1b[31mred");

            for (const value of [MISSING, 1, true, ["documents"], { name: "database" }])
            {
                expect(readStaged(withField(["startOptions", fieldName], value))).toBeNull();
            }
        }
    });

    test("--max-jobs reads as null or from 1 to the largest safe integer, and is refused outside that", () =>
    {
        expect(readStaged(withField(["startOptions", "maxJobs"], null))?.startOptions.maxJobs).toBeNull();
        expect(readStaged(withField(["startOptions", "maxJobs"], 1))?.startOptions.maxJobs).toBe(1);
        expect(readStaged(withField(["startOptions", "maxJobs"], MAXIMUM_SAFE_INTEGER))?.startOptions.maxJobs)
            .toBe(MAXIMUM_SAFE_INTEGER);

        for (const maxJobs of [0, -1, 1.5, 2 ** 53, "500", MISSING])
        {
            expect(readStaged(withField(["startOptions", "maxJobs"], maxJobs))).toBeNull();
        }
    });

    test("--max-seconds reads as null or from 1 to the timer ceiling in whole seconds, and is refused one second past it", () =>
    {
        expect(readStaged(withField(["startOptions", "maxSeconds"], null))?.startOptions.maxSeconds).toBeNull();
        expect(readStaged(withField(["startOptions", "maxSeconds"], 1))?.startOptions.maxSeconds).toBe(1);
        expect(readStaged(withField(["startOptions", "maxSeconds"], MAXIMUM_SECONDS))?.startOptions.maxSeconds)
            .toBe(MAXIMUM_SECONDS);

        for (const maxSeconds of [MAXIMUM_SECONDS + 1, 0, -1, 1.5, "3600", MISSING])
        {
            expect(readStaged(withField(["startOptions", "maxSeconds"], maxSeconds))).toBeNull();
        }
    });
});

describe("QueueStatusFile.read() judges the worker slots, one per worker queue:start was asked for, in order", () =>
{
    test("a slot list shorter or longer than the recorded worker count, or an empty one, is refused", () =>
    {
        const workers = stagedRecord()["workers"] as unknown[];

        expect(readStaged(withField(["workers"], workers.slice(0, 1)))).toBeNull();
        expect(readStaged(withField(["workers"], [...workers, { ...(workers[1] as object), slot: 3 }]))).toBeNull();
        expect(readStaged(withField(["workers"], []))).toBeNull();
    });

    test("slots that are missing, or not an array, are refused", () =>
    {
        for (const workers of [MISSING, null, "1,2", { 0: TestQueueSnapshots.worker(1), 1: TestQueueSnapshots.worker(2) }])
        {
            expect(readStaged(withField(["workers"], workers))).toBeNull();
        }
    });

    test("a slot that is not an object is refused", () =>
    {
        for (const slot of [null, "slot 2", 2, [2]])
        {
            expect(readStaged(withField(["workers", 1], slot))).toBeNull();
        }
    });

    test("each slot must carry its own position from 1: slots out of order, repeated or numbered otherwise are refused", () =>
    {
        expect(readStaged(withField(["workers", 0, "slot"], 2))).toBeNull();
        expect(readStaged(withField(["workers", 1, "slot"], 1))).toBeNull();

        for (const slotNumber of [0, 3, 1.5, "2", null, MISSING])
        {
            expect(readStaged(withField(["workers", 1, "slot"], slotNumber))).toBeNull();
        }
    });

    test("a slot's pid reads as null while it has no worker, and is refused at 0, below it, as a fraction or as text", () =>
    {
        expect(readStaged(withField(["workers", 0, "pid"], null))?.workers[0]?.pid).toBeNull();

        for (const pid of [0, -1, 1.5, 1e21, "525252", MISSING])
        {
            expect(readStaged(withField(["workers", 0, "pid"], pid))).toBeNull();
        }
    });

    test("each of the five slot states reads", () =>
    {
        for (const state of Object.values(WorkerSlotState))
        {
            expect(readStaged(withField(["workers", 0, "state"], state))?.workers[0]?.state).toBe(state);
        }
    });

    test("a state that is not one of the five, in any spelling, is refused", () =>
    {
        for (const state of ["Running", "RUNNING", "running ", "", "crashed", null, 1, MISSING])
        {
            expect(readStaged(withField(["workers", 0, "state"], state))).toBeNull();
        }
    });

    test("a slot's restart count reads from 0, and is refused below it, as a fraction, past the safe integers or as text", () =>
    {
        expect(readStaged(withField(["workers", 0, "restarts"], 0))?.workers[0]?.restarts).toBe(0);
        expect(readStaged(withField(["workers", 0, "restarts"], MAXIMUM_SAFE_INTEGER))?.workers[0]?.restarts)
            .toBe(MAXIMUM_SAFE_INTEGER);

        for (const restarts of [-1, 1.5, 2 ** 53, "3", null, MISSING])
        {
            expect(readStaged(withField(["workers", 0, "restarts"], restarts))).toBeNull();
        }
    });

    test("a hand-written -0 restart count reads as zero", () =>
    {
        // JSON.stringify never writes -0, but JSON.parse reads it, and every
        // reader counts it as no restarts.
        const snapshot = readWithRawToken(["workers", 0, "restarts"], "-0");

        expect(snapshot).not.toBeNull();
        expect(snapshot!.workers[0]!.restarts === 0).toBe(true);
        expect(String(snapshot!.workers[0]!.restarts)).toBe("0");
    });

    test("when a failing slot restarts reads as null or as text, and is refused as anything else", () =>
    {
        expect(readStaged(withField(["workers", 1, "restartsAt"], null))?.workers[1]?.restartsAt).toBeNull();

        for (const restartsAt of [MISSING, 1_762_941_604_000, { at: "soon" }])
        {
            expect(readStaged(withField(["workers", 1, "restartsAt"], restartsAt))).toBeNull();
        }
    });
});

describe("QueueStatusFile.read() judges how a slot's last worker ended", () =>
{
    test("a slot whose worker has not ended reads its last exit as null, but a missing last exit is refused", () =>
    {
        expect(readStaged(withField(["workers", 1, "lastExit"], null))?.workers[1]?.lastExit).toBeNull();
        expect(readStaged(withField(["workers", 1, "lastExit"], MISSING))).toBeNull();
    });

    test("a last exit that is not an object is refused, rather than read as no exit", () =>
    {
        for (const lastExit of ["SIGKILL", 1, [null, "SIGKILL"], true])
        {
            expect(readStaged(withField(["workers", 1, "lastExit"], lastExit))).toBeNull();
        }
    });

    test("an exit code reads as null for a signal, and from 0 to 255, the codes a process can exit with", () =>
    {
        for (const code of [null, 0, 1, 255])
        {
            expect(readStaged(withField(["workers", 1, "lastExit", "code"], code))?.workers[1]?.lastExit?.code).toBe(code);
        }
    });

    test("an exit code past 255, below 0, a fraction, as text or missing is refused", () =>
    {
        for (const code of [256, -1, 1.5, "1", MISSING])
        {
            expect(readStaged(withField(["workers", 1, "lastExit", "code"], code))).toBeNull();
        }
    });

    test("the signal reads as null or as text, and is refused as a number or when missing", () =>
    {
        expect(readStaged(withField(["workers", 1, "lastExit", "signal"], null))?.workers[1]?.lastExit?.signal).toBeNull();

        for (const signal of [9, MISSING, ["SIGKILL"]])
        {
            expect(readStaged(withField(["workers", 1, "lastExit", "signal"], signal))).toBeNull();
        }
    });

    test("when it ended is text, and is refused as null, a number or when missing", () =>
    {
        for (const at of [null, 1_762_941_600_000, MISSING])
        {
            expect(readStaged(withField(["workers", 1, "lastExit", "at"], at))).toBeNull();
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
