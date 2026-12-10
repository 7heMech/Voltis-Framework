import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join as joinPath } from "node:path";

import { ServerAlreadyRunningError } from "@voltis/modules/Server/Errors/ServerAlreadyRunningError";
import { ServerError } from "@voltis/modules/Server/Errors/ServerError";
import { ProcessSignaller } from "@voltis/modules/Server/Instance/ProcessSignaller";
import { ServerInstanceRecorder } from "@voltis/modules/Server/Instance/ServerInstanceRecorder";
import { ServerPidFile } from "@voltis/modules/Server/Instance/ServerPidFile";
import type {
    LiveInstanceCounters,
    ServerBoundAddress,
    ServerInstanceMetadata,
} from "@voltis/modules/Server/Instance/ServerInstanceRecorder";
import { ServerStatusFile } from "@voltis/modules/Server/Instance/ServerStatusFile";
import type { ServerStatusSnapshot } from "@voltis/modules/Server/Instance/ServerStatusFile";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { datetimeConfig } from "@voltis/modules/Testing/Internal/DateTime/DateTimeFixtureDefaults";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import type { LogRecord } from "@voltis/modules/Logging/LogRecord";
import {
    ensureTestLoggerBootstrapped,
    flushTestLogger,
    installCapturingLogger,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * ServerInstanceRecorder owns the on-disk record of a running server:
 * the single-instance guard against the pid file, the status/heartbeat
 * snapshot, and their teardown. These tests drive it against REAL pid
 * and status files on a per-test temp directory, with a scripted
 * ProcessSignaller standing in for OS liveness checks so no real
 * process is ever probed or signalled. Heartbeat behaviour is observed
 * through the `heartbeatIntervalMs` test seam; all timing assertions
 * are monotonic (>=) with bounded polls, never exact tick counts.
 */

// ---------------------------------------------------------------------------
// Test doubles and helpers (declared above the tests that use them).
// ---------------------------------------------------------------------------

/**
 * A ProcessSignaller whose liveness answer is scripted and whose probes
 * are recorded — so tests can pin not only whether the guard threw, but
 * WHICH branch produced the outcome (a malformed pid must never reach a
 * liveness probe; our own pid must short-circuit before one).
 */
class ScriptedProcessSignaller extends ProcessSignaller
{
    public readonly probedPids: number[] = [];

    private readonly aliveAnswer: boolean;

    public constructor(aliveAnswer: boolean)
    {
        super();
        this.aliveAnswer = aliveAnswer;
    }

    public override isAlive(pid: number): boolean
    {
        this.probedPids.push(pid);
        return this.aliveAnswer;
    }
}

/**
 * A ServerStatusFile whose first write succeeds and every later write
 * throws — simulating a disk that filled up after the server published
 * its first snapshot. `remove()` stays real so teardown is exercised
 * against the actual file.
 */
class WriteOnceThenFailStatusFile extends ServerStatusFile
{
    public writeAttempts: number = 0;

    public override write(snapshot: ServerStatusSnapshot): void
    {
        this.writeAttempts += 1;

        if (this.writeAttempts === 1)
        {
            super.write(snapshot);
            return;
        }

        throw new Error("Simulated status snapshot write failure — disk full.");
    }
}

/**
 * A ServerStatusFile whose every write throws — simulating a status
 * file that cannot be published at all (unwritable path, full disk at
 * bind time). `remove()` stays real.
 */
class AlwaysFailingStatusFile extends ServerStatusFile
{
    public override write(_snapshot: ServerStatusSnapshot): void
    {
        throw new Error("Simulated status snapshot write failure at publish time.");
    }
}

/**
 * A ServerStatusFile whose write outcomes follow a script — entry N
 * decides write N+1 (true = real write, false = throw), and attempts
 * past the script's end repeat its last entry. Lets a test walk the
 * heartbeat through fail → recover → fail again and observe the
 * warn-once de-duplication flag resetting on recovery.
 */
class ScriptedOutcomeStatusFile extends ServerStatusFile
{
    public writeAttempts: number = 0;

    private readonly writeOutcomes: readonly boolean[];

    public constructor(basePath: string, writeOutcomes: readonly boolean[])
    {
        super(basePath);
        this.writeOutcomes = writeOutcomes;
    }

    public override write(snapshot: ServerStatusSnapshot): void
    {
        const outcomeIndex = Math.min(this.writeAttempts, this.writeOutcomes.length - 1);
        this.writeAttempts += 1;

        if (this.writeOutcomes[outcomeIndex] === true)
        {
            super.write(snapshot);

            return;
        }

        throw new Error("Simulated status snapshot write failure — scripted.");
    }
}

/**
 * A ServerPidFile whose first write succeeds and every later write throws,
 * as one whose folder became unwritable after the server started.
 * `read()` and `remove()` stay real.
 */
class WritesOncePidFile extends ServerPidFile
{
    private hasWritten: boolean = false;

    public override write(pid: number): void
    {
        if (this.hasWritten)
        {
            throw new Error("Simulated pid file write failure after the first write.");
        }

        this.hasWritten = true;
        super.write(pid);
    }
}

/**
 * A ServerPidFile whose `remove()` throws — simulating a lock the
 * process can no longer delete (permissions yanked mid-run). Writes
 * stay real so the teardown genuinely has something to fail on.
 */
class UnremovablePidFile extends ServerPidFile
{
    public override remove(): void
    {
        throw new Error("Simulated pid file removal failure — permission denied.");
    }
}

function buildMetadata(): ServerInstanceMetadata
{
    return {
        // Emoji on purpose: the snapshot round-trips through JSON on
        // disk, and an astral character proves the UTF-8 write/read
        // path does not corrupt it.
        appName: "Recorder Test App 🙂",
        environment: "testing",
        resolvedShutdownTimeoutMs: 12_500,
        entry: "/srv/app/main.ts",
        logFiles: ["/srv/app/storage/logs/app.log", "/srv/app/storage/logs/http.log"],
    };
}

function buildBoundAddress(): ServerBoundAddress
{
    return {
        hostname: "127.0.0.1",
        port: 8123,
        url: "http://127.0.0.1:8123/",
    };
}

function pidFilePathFor(rootPath: string): string
{
    return joinPath(rootPath, "storage", "framework", "server.pid");
}

function statusFilePathFor(rootPath: string): string
{
    return joinPath(rootPath, "storage", "framework", "server.status.json");
}

/** Write raw pid-file contents directly, bypassing ServerPidFile's formatting. */
function writeRawPidFile(rootPath: string, contents: string): void
{
    const pidFilePath = pidFilePathFor(rootPath);

    mkdirSync(dirname(pidFilePath), { recursive: true });
    writeFileSync(pidFilePath, contents, "utf-8");
}

function readSnapshotFrom(rootPath: string): ServerStatusSnapshot | null
{
    return new ServerStatusFile(rootPath).read();
}

/** Bounded poll — resolves true as soon as the condition holds, false at the deadline. */
async function pollUntil(condition: () => boolean, timeoutMs: number): Promise<boolean>
{
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline)
    {
        if (condition() === true)
        {
            return true;
        }

        await Bun.sleep(10);
    }

    return condition();
}

/**
 * The captured records on the Server channel at one level whose message
 * contains the given fragment — the shape every diagnostic assertion
 * needs: WHICH branch logged, at WHICH level, saying WHAT.
 */
function serverRecords(
    records: readonly LogRecord[],
    level: LogLevel,
    messageFragment: string
): readonly LogRecord[]
{
    return records.filter(
        (record) =>
            record.channel === "Server"
            && record.level === level
            && record.message.includes(messageFragment)
    );
}

// ---------------------------------------------------------------------------
// Shared per-test state and lifecycle.
// ---------------------------------------------------------------------------

let temporaryRootPath: string;

// Every recorder built through buildRecorder is stopped in afterEach —
// recordStopped is idempotent and safe pre-start, so tracking every
// instance (even ones that never started) guarantees no heartbeat timer
// outlives its test.
const activeRecorders: ServerInstanceRecorder[] = [];

type BuildRecorderOverrides = {
    readonly signaller?: ProcessSignaller;
    readonly pidFile?: ServerPidFile;
    readonly statusFile?: ServerStatusFile;
    readonly heartbeatIntervalMs?: number;
};

function buildRecorder(rootPath: string, overrides: BuildRecorderOverrides = {}): ServerInstanceRecorder
{
    const recorder = new ServerInstanceRecorder({
        basePath: rootPath,
        metadata: buildMetadata(),
        signaller: overrides.signaller ?? new ScriptedProcessSignaller(false),
        ...(overrides.pidFile !== undefined ? { pidFile: overrides.pidFile } : {}),
        ...(overrides.statusFile !== undefined ? { statusFile: overrides.statusFile } : {}),
        ...(overrides.heartbeatIntervalMs !== undefined ? { heartbeatIntervalMs: overrides.heartbeatIntervalMs } : {}),
    });

    activeRecorders.push(recorder);

    return recorder;
}

beforeAll(() => {
    // The recorder logs through the global log(); production binds the
    // Logger in Application's constructor, which unit tests never run.
    ensureTestLoggerBootstrapped();
});

beforeEach(() => {
    // Snapshot timestamps go through Clock.now().toIso(), which reads
    // config('datetime.iso.precision') — seed the canonical datetime
    // defaults so composing a snapshot works outside a full boot.
    const repository = installTestConfigRepository();
    repository.register("datetime", datetimeConfig, "test");

    temporaryRootPath = mkdtempSync(joinPath(tmpdir(), "voltis-server-instance-recorder-"));
});

afterEach(() => {
    // Nested finally: a throwing teardown step (recordStopped is
    // never-throws by contract, but that contract is itself under test
    // here) must not skip the temp-dir removal or the global config
    // reset — a leaked global would surface as an unrelated failure in
    // another file.
    try
    {
        for (const recorder of activeRecorders)
        {
            recorder.recordStopped();
        }
    }
    finally
    {
        activeRecorders.length = 0;

        try
        {
            rmSync(temporaryRootPath, { recursive: true, force: true });
        }
        finally
        {
            clearGlobalConfigState();
        }
    }
});

// ---------------------------------------------------------------------------
// Tests.
// ---------------------------------------------------------------------------

describe("assertNoLiveInstance — the single-instance guard", () => {
    test("a clean app directory with no pid file passes the guard without consulting process liveness", () => {
        const guardSignaller = new ScriptedProcessSignaller(true);
        const recorder = buildRecorder(temporaryRootPath, { signaller: guardSignaller });

        expect(() => recorder.assertNoLiveInstance()).not.toThrow();

        // No recorded pid means there is nothing to probe — a liveness
        // check here would mean the guard invented a pid from nowhere.
        expect(guardSignaller.probedPids).toEqual([]);
    });

    test("a recorded pid belonging to a live foreign process refuses the start with ServerAlreadyRunningError carrying the pid, the lock path, and the server:status hint", () => {
        const foreignPid = process.pid + 1;
        writeRawPidFile(temporaryRootPath, `${foreignPid}\n`);

        const guardSignaller = new ScriptedProcessSignaller(true);
        const recorder = buildRecorder(temporaryRootPath, { signaller: guardSignaller });

        let caughtError: unknown = null;

        try
        {
            recorder.assertNoLiveInstance();
        }
        catch (guardError)
        {
            caughtError = guardError;
        }

        expect(caughtError).toBeInstanceOf(ServerAlreadyRunningError);

        const alreadyRunningError = caughtError as ServerAlreadyRunningError;

        expect(alreadyRunningError.existingPid).toBe(foreignPid);
        expect(alreadyRunningError.pidFilePath).toBe(pidFilePathFor(temporaryRootPath));

        // Path-unique signal: only the live-instance refusal points the
        // operator at the server:status / server:stop commands.
        expect(alreadyRunningError.message).toContain("server:status");
        expect(alreadyRunningError.message).toContain("server:stop");

        // The refusal came from a liveness probe of exactly the recorded pid.
        expect(guardSignaller.probedPids).toEqual([foreignPid]);
    });

    test("a recorded pid whose process is no longer running is treated as a stale leftover — the guard probes it, then passes", () => {
        const stalePid = process.pid + 1;
        writeRawPidFile(temporaryRootPath, `${stalePid}\n`);

        const guardSignaller = new ScriptedProcessSignaller(false);
        const recorder = buildRecorder(temporaryRootPath, { signaller: guardSignaller });

        expect(() => recorder.assertNoLiveInstance()).not.toThrow();

        // The stale-tolerance branch is only reachable through a probe
        // that answered dead — pin that the probe actually ran, so this
        // cannot pass by the file being misread as absent.
        expect(guardSignaller.probedPids).toEqual([stalePid]);
    });

    test("a recorded pid naming this very process passes the guard without a liveness probe — a process cannot conflict with itself", () => {
        writeRawPidFile(temporaryRootPath, `${process.pid}\n`);

        // Adversarial answer: our own pid IS alive, so if the own-pid
        // branch were removed the probe would answer true and the guard
        // would wrongly refuse its own restart.
        const guardSignaller = new ScriptedProcessSignaller(true);
        const recorder = buildRecorder(temporaryRootPath, { signaller: guardSignaller });

        expect(() => recorder.assertNoLiveInstance()).not.toThrow();
        expect(guardSignaller.probedPids).toEqual([]);
    });

    describe("malformed pid file contents are treated as no recorded instance — never probed, never a refusal", () => {
        const malformedPidFileCases: readonly { readonly label: string; readonly contents: string }[] = [
            { label: "an empty file", contents: "" },
            { label: "whitespace only", contents: "  \n" },
            { label: "non-numeric text", contents: "not-a-pid\n" },
            { label: "a negative number", contents: "-42\n" },
            { label: "pid zero", contents: "0\n" },
            { label: "a fractional number", contents: "12.5\n" },
            { label: "a pid beyond safe-integer range", contents: "99999999999999999999\n" },
            { label: "an emoji", contents: "🙂\n" },
            { label: "digits split by an embedded NUL byte", contents: "12\x0034\n" },
        ];

        for (const malformedCase of malformedPidFileCases)
        {
            test(`${malformedCase.label} passes the guard`, () => {
                writeRawPidFile(temporaryRootPath, malformedCase.contents);

                // Adversarial answer: if the garbage were coerced into a
                // pid and probed, the scripted "alive" answer would turn
                // this into a wrongful ServerAlreadyRunningError.
                const guardSignaller = new ScriptedProcessSignaller(true);
                const recorder = buildRecorder(temporaryRootPath, { signaller: guardSignaller });

                expect(() => recorder.assertNoLiveInstance()).not.toThrow();
                expect(guardSignaller.probedPids).toEqual([]);
            });
        }
    });
});

describe("recordStarted — publishing the instance record", () => {
    test("writes the pid file containing this process's pid as plain text", () => {
        const recorder = buildRecorder(temporaryRootPath);

        recorder.recordStarted(buildBoundAddress(), () => ({ requestsServed: 0, activeRequests: 0 }));

        const rawPidContents = readFileSync(pidFilePathFor(temporaryRootPath), "utf-8");

        expect(rawPidContents.trim()).toBe(String(process.pid));
    });

    test("the first status snapshot carries every identity, address, and counter field with parseable ISO timestamps", () => {
        const recorder = buildRecorder(temporaryRootPath);
        const boundAddress = buildBoundAddress();
        const metadata = buildMetadata();
        const readCounters = (): LiveInstanceCounters => ({ requestsServed: 41, activeRequests: 3 });

        recorder.recordStarted(boundAddress, readCounters);

        const snapshot = readSnapshotFrom(temporaryRootPath);

        expect(snapshot).not.toBeNull();

        if (snapshot === null)
        {
            throw new Error("unreachable");
        }

        expect(snapshot.pid).toBe(process.pid);
        expect(snapshot.hostname).toBe(boundAddress.hostname);
        expect(snapshot.port).toBe(boundAddress.port);
        expect(snapshot.url).toBe(boundAddress.url);
        expect(snapshot.appName).toBe(metadata.appName);
        expect(snapshot.environment).toBe(metadata.environment);
        expect(snapshot.resolvedShutdownTimeoutMs).toBe(metadata.resolvedShutdownTimeoutMs);
        expect(snapshot.entry).toBe(metadata.entry);
        expect(snapshot.logFiles).toEqual(metadata.logFiles);
        expect(snapshot.requestsServed).toBe(41);
        expect(snapshot.activeRequests).toBe(3);

        expect(Number.isNaN(Date.parse(snapshot.startedAt))).toBe(false);
        expect(Number.isNaN(Date.parse(snapshot.heartbeatAt))).toBe(false);
        expect(snapshot.startedAt.endsWith("Z")).toBe(true);
        expect(snapshot.heartbeatAt.endsWith("Z")).toBe(true);
        expect(Date.parse(snapshot.heartbeatAt)).toBeGreaterThanOrEqual(Date.parse(snapshot.startedAt));
    });
});

describe("heartbeat — refreshing the status snapshot on the configured cadence", () => {
    test("a later snapshot has an advanced heartbeatAt and re-read counters while startedAt stays fixed", async () => {
        let requestsServedSoFar = 0;

        const readCounters = (): LiveInstanceCounters => {
            requestsServedSoFar += 1;

            return { requestsServed: requestsServedSoFar, activeRequests: 1 };
        };

        const recorder = buildRecorder(temporaryRootPath, { heartbeatIntervalMs: 25 });

        recorder.recordStarted(buildBoundAddress(), readCounters);

        const initialSnapshot = readSnapshotFrom(temporaryRootPath);

        expect(initialSnapshot).not.toBeNull();

        if (initialSnapshot === null)
        {
            throw new Error("unreachable");
        }

        const snapshotAdvanced = await pollUntil(() => {
            const currentSnapshot = readSnapshotFrom(temporaryRootPath);

            return currentSnapshot !== null
                && currentSnapshot.heartbeatAt !== initialSnapshot.heartbeatAt
                && currentSnapshot.requestsServed > initialSnapshot.requestsServed;
        }, 2_000);

        expect(snapshotAdvanced).toBe(true);

        const refreshedSnapshot = readSnapshotFrom(temporaryRootPath);

        expect(refreshedSnapshot).not.toBeNull();

        if (refreshedSnapshot === null)
        {
            throw new Error("unreachable");
        }

        // Monotonic assertions only — the number of ticks that fired in
        // the window is scheduler-dependent and never pinned exactly.
        expect(Date.parse(refreshedSnapshot.heartbeatAt))
            .toBeGreaterThanOrEqual(Date.parse(initialSnapshot.heartbeatAt));
        expect(refreshedSnapshot.requestsServed).toBeGreaterThanOrEqual(initialSnapshot.requestsServed + 1);

        // A heartbeat refreshes the record; it must never look like a restart.
        expect(refreshedSnapshot.startedAt).toBe(initialSnapshot.startedAt);
        expect(refreshedSnapshot.pid).toBe(process.pid);
    });
});

describe("recordStopped — tearing the instance record down", () => {
    test("removes both files and stops the heartbeat — a live timer would recreate the status file, so it must stay gone", async () => {
        const recorder = buildRecorder(temporaryRootPath, { heartbeatIntervalMs: 25 });

        recorder.recordStarted(buildBoundAddress(), () => ({ requestsServed: 0, activeRequests: 0 }));

        expect(existsSync(pidFilePathFor(temporaryRootPath))).toBe(true);
        expect(existsSync(statusFilePathFor(temporaryRootPath))).toBe(true);

        recorder.recordStopped();

        expect(existsSync(pidFilePathFor(temporaryRootPath))).toBe(false);
        expect(existsSync(statusFilePathFor(temporaryRootPath))).toBe(false);

        // Several 25ms intervals' worth of waiting: a surviving timer
        // would rewrite the status file (its write recreates the tree),
        // so continued absence proves the heartbeat genuinely stopped.
        await Bun.sleep(150);

        expect(existsSync(statusFilePathFor(temporaryRootPath))).toBe(false);
        expect(existsSync(pidFilePathFor(temporaryRootPath))).toBe(false);
    });

    test("is idempotent — a second call after a completed teardown neither throws nor resurrects anything", () => {
        const recorder = buildRecorder(temporaryRootPath);

        recorder.recordStarted(buildBoundAddress(), () => ({ requestsServed: 0, activeRequests: 0 }));
        recorder.recordStopped();

        expect(() => recorder.recordStopped()).not.toThrow();
        expect(existsSync(pidFilePathFor(temporaryRootPath))).toBe(false);
        expect(existsSync(statusFilePathFor(temporaryRootPath))).toBe(false);
    });

    test("is safe before recordStarted — no throw, and the storage tree is never created", () => {
        const recorder = buildRecorder(temporaryRootPath);

        expect(() => recorder.recordStopped()).not.toThrow();
        expect(existsSync(joinPath(temporaryRootPath, "storage"))).toBe(false);
    });
});

describe("recordEndedByFatalFailure — leaving the record for server:status after a fatal failure", () => {
    // A process a fatal failure ends exits with code 1 after a graceful
    // shutdown, whose own teardown would remove both files and make the
    // crash read as a clean stop. Left in place, the pid file names a dead
    // process, which is how server:status reports an unclean exit.

    test("leaves both files in place, and a later recordStopped() removes neither", () => {
        const recorder = buildRecorder(temporaryRootPath);

        recorder.recordStarted(buildBoundAddress(), () => ({ requestsServed: 0, activeRequests: 0 }));
        recorder.recordEndedByFatalFailure();
        recorder.recordStopped();

        expect(readFileSync(pidFilePathFor(temporaryRootPath), "utf-8").trim()).toBe(String(process.pid));
        expect(readSnapshotFrom(temporaryRootPath)?.pid).toBe(process.pid);
    });

    test("writes one last snapshot with the counters as they were when the failure arrived", () => {
        const recorder = buildRecorder(temporaryRootPath);
        let requestsServed = 3;

        recorder.recordStarted(buildBoundAddress(), () => ({ requestsServed: requestsServed, activeRequests: 1 }));
        requestsServed = 41;
        recorder.recordEndedByFatalFailure();

        expect(readSnapshotFrom(temporaryRootPath)?.requestsServed).toBe(41);
    });

    test("stops the heartbeat, so the snapshot left behind is never rewritten", async () => {
        const recorder = buildRecorder(temporaryRootPath, { heartbeatIntervalMs: 25 });
        let requestsServed = 0;

        recorder.recordStarted(buildBoundAddress(), () => ({ requestsServed: requestsServed, activeRequests: 0 }));
        recorder.recordEndedByFatalFailure();

        const leftBehind = readSnapshotFrom(temporaryRootPath);

        requestsServed = 99;
        await Bun.sleep(150);

        expect(readSnapshotFrom(temporaryRootPath)).toEqual(leftBehind);
    });

    test("writes both files again when a shutdown had already removed them, so a failure late in a shutdown still reads as an unclean exit", () => {
        const recorder = buildRecorder(temporaryRootPath);

        recorder.recordStarted(buildBoundAddress(), () => ({ requestsServed: 5, activeRequests: 0 }));
        recorder.recordStopped();

        expect(existsSync(pidFilePathFor(temporaryRootPath))).toBe(false);

        recorder.recordEndedByFatalFailure();

        expect(readFileSync(pidFilePathFor(temporaryRootPath), "utf-8").trim()).toBe(String(process.pid));
        expect(readSnapshotFrom(temporaryRootPath)?.pid).toBe(process.pid);
        expect(readSnapshotFrom(temporaryRootPath)?.requestsServed).toBe(5);
    });

    test("writes nothing back when another instance has taken the lock since, leaving that instance's files as they are", async () => {
        const recorder = buildRecorder(temporaryRootPath);
        const capture = installCapturingLogger();

        log().setLevel(LogLevel.DEBUG);

        try
        {
            recorder.recordStarted(buildBoundAddress(), () => ({ requestsServed: 0, activeRequests: 0 }));
            recorder.recordStopped();
            writeRawPidFile(temporaryRootPath, "424242\n");
            recorder.recordEndedByFatalFailure();

            expect(readFileSync(pidFilePathFor(temporaryRootPath), "utf-8")).toBe("424242\n");
            expect(existsSync(statusFilePathFor(temporaryRootPath))).toBe(false);

            await flushTestLogger();

            expect(serverRecords(capture.transport.records(), LogLevel.DEBUG, "another instance (424242) has taken the lock")).toHaveLength(1);
        }
        finally
        {
            capture.restore();
        }
    });

    test("writes nothing for an instance that never recorded itself, as a process that crashed before its server started", () => {
        const recorder = buildRecorder(temporaryRootPath);

        recorder.recordEndedByFatalFailure();

        expect(existsSync(joinPath(temporaryRootPath, "storage"))).toBe(false);
    });

    test("a status file that cannot be written back is warned about and never thrown, and the pid file left makes server:status report an unclean exit", async () => {
        const statusFile = new ScriptedOutcomeStatusFile(temporaryRootPath, [true, false]);
        const recorder = buildRecorder(temporaryRootPath, { statusFile: statusFile });
        const capture = installCapturingLogger();

        try
        {
            recorder.recordStarted(buildBoundAddress(), () => ({ requestsServed: 0, activeRequests: 0 }));
            recorder.recordStopped();

            expect(() => recorder.recordEndedByFatalFailure()).not.toThrow();
            expect(readFileSync(pidFilePathFor(temporaryRootPath), "utf-8").trim()).toBe(String(process.pid));
            expect(existsSync(statusFilePathFor(temporaryRootPath))).toBe(false);

            await flushTestLogger();

            const warnings = serverRecords(capture.transport.records(), LogLevel.WARN, "A fatal failure is ending this process");

            expect(warnings).toHaveLength(1);
            expect(warnings[0]?.message).toBe(
                "A fatal failure is ending this process, and the shutdown had already removed its pid and status files. " +
                "Its status file could not be written back, though its pid file was, so 'server:status' will say the " +
                "server exited uncleanly, without the last snapshot of its counters. The fatal failure's own log " +
                "record says how the process ended."
            );
            expect(String(warnings[0]?.context["error"])).toContain("scripted");
        }
        finally
        {
            capture.restore();
        }
    });

    test("a pid file that cannot be written back is warned about as a stop that will read as clean, and nothing is left on disk", async () => {
        const recorder = buildRecorder(temporaryRootPath, { pidFile: new WritesOncePidFile(temporaryRootPath) });
        const capture = installCapturingLogger();

        try
        {
            recorder.recordStarted(buildBoundAddress(), () => ({ requestsServed: 0, activeRequests: 0 }));
            recorder.recordStopped();

            expect(() => recorder.recordEndedByFatalFailure()).not.toThrow();
            expect(existsSync(pidFilePathFor(temporaryRootPath))).toBe(false);
            expect(existsSync(statusFilePathFor(temporaryRootPath))).toBe(false);

            await flushTestLogger();

            const warnings = serverRecords(capture.transport.records(), LogLevel.WARN, "A fatal failure is ending this process");

            expect(warnings).toHaveLength(1);
            expect(warnings[0]?.message).toContain(
                "Neither file could be written back, so 'server:status' will say the server stopped cleanly, though it did not."
            );
        }
        finally
        {
            capture.restore();
        }
    });

    test("is idempotent: a second call writes the same record and throws nothing", () => {
        const recorder = buildRecorder(temporaryRootPath);

        recorder.recordStarted(buildBoundAddress(), () => ({ requestsServed: 2, activeRequests: 0 }));
        recorder.recordEndedByFatalFailure();

        expect(() => recorder.recordEndedByFatalFailure()).not.toThrow();
        expect(readSnapshotFrom(temporaryRootPath)?.requestsServed).toBe(2);
    });
});

describe("heartbeat write-failure resilience", () => {
    test("a status file whose writes start failing after the first snapshot never crashes the recorder, and teardown still removes both files", async () => {
        const flakyStatusFile = new WriteOnceThenFailStatusFile(temporaryRootPath);
        const recorder = buildRecorder(temporaryRootPath, {
            statusFile: flakyStatusFile,
            heartbeatIntervalMs: 25,
        });

        // The first write (the readiness snapshot) succeeds, so the
        // start itself is unaffected by the impending failures.
        recorder.recordStarted(buildBoundAddress(), () => ({ requestsServed: 0, activeRequests: 0 }));

        expect(flakyStatusFile.writeAttempts).toBe(1);
        expect(existsSync(pidFilePathFor(temporaryRootPath))).toBe(true);
        expect(existsSync(statusFilePathFor(temporaryRootPath))).toBe(true);

        // At least two heartbeat ticks must fire and throw inside the
        // recorder; reaching this point without an unhandled timer
        // exception failing the run is the survival proof.
        const failingTicksObserved = await pollUntil(() => flakyStatusFile.writeAttempts >= 3, 2_000);

        expect(failingTicksObserved).toBe(true);

        recorder.recordStopped();

        expect(existsSync(pidFilePathFor(temporaryRootPath))).toBe(false);
        expect(existsSync(statusFilePathFor(temporaryRootPath))).toBe(false);
    });
});

describe("Regression: a refused or abandoned start leaves no trace on disk", () => {
    // The guard runs BEFORE the bind. If it ever created files, a start
    // that failed after the guard (port in use, boot error) would leave
    // a phantom instance record for the next start to trip over.

    test("assertNoLiveInstance on a clean directory creates nothing — not even the storage tree", () => {
        const recorder = buildRecorder(temporaryRootPath);

        recorder.assertNoLiveInstance();

        expect(existsSync(joinPath(temporaryRootPath, "storage"))).toBe(false);
    });

    test("a refusal leaves the running instance's pid file byte-for-byte intact and writes no status file", () => {
        const foreignPid = process.pid + 1;
        const originalPidFileContents = `${foreignPid}\n`;
        writeRawPidFile(temporaryRootPath, originalPidFileContents);

        const recorder = buildRecorder(temporaryRootPath, {
            signaller: new ScriptedProcessSignaller(true),
        });

        expect(() => recorder.assertNoLiveInstance()).toThrow(ServerAlreadyRunningError);

        expect(readFileSync(pidFilePathFor(temporaryRootPath), "utf-8")).toBe(originalPidFileContents);
        expect(existsSync(statusFilePathFor(temporaryRootPath))).toBe(false);
    });

    test("the guard's refusal error is part of the ServerError family, so one instanceof check catches every server lifecycle failure", () => {
        writeRawPidFile(temporaryRootPath, `${process.pid + 1}\n`);

        const recorder = buildRecorder(temporaryRootPath, {
            signaller: new ScriptedProcessSignaller(true),
        });

        let caughtError: unknown = null;

        try
        {
            recorder.assertNoLiveInstance();
        }
        catch (thrownError)
        {
            caughtError = thrownError;
        }

        expect(caughtError).toBeInstanceOf(ServerAlreadyRunningError);
        expect(caughtError).toBeInstanceOf(ServerError);
    });

    test("Regression: a status write that fails during recordStarted removes the just-written pid file and rethrows — a half-published start must not leave the lock claiming a doomed server", () => {
        // The bug class: pidFile.write succeeded, statusFile.write threw,
        // `recorded` never flipped true — so the run()-failure release
        // path (recordStopped) early-returned and the orphan lock
        // survived until stale detection.
        const recorder = buildRecorder(temporaryRootPath, {
            statusFile: new AlwaysFailingStatusFile(temporaryRootPath),
        });

        expect(
            () => recorder.recordStarted(buildBoundAddress(), () => ({ requestsServed: 0, activeRequests: 0 }))
        ).toThrow("Simulated status snapshot write failure at publish time.");

        expect(existsSync(pidFilePathFor(temporaryRootPath))).toBe(false);
        expect(existsSync(statusFilePathFor(temporaryRootPath))).toBe(false);
    });
});

describe("recordStopped never throws — the contract stopAll's finally relies on", () => {
    test("a pid file that cannot be removed is logged and swallowed, so a drain failure in the same finally is never masked", () => {
        const unremovablePidFile = new UnremovablePidFile(temporaryRootPath);
        const recorder = buildRecorder(temporaryRootPath, { pidFile: unremovablePidFile });

        recorder.recordStarted(buildBoundAddress(), () => ({ requestsServed: 0, activeRequests: 0 }));

        // The pin: ServerManager.stopAll calls this inside a finally —
        // if it threw, the removal error would REPLACE whatever drain
        // error was already unwinding.
        expect(() => recorder.recordStopped()).not.toThrow();

        // The lock genuinely could not be removed; the status file's
        // real removal never ran because the pid removal threw first —
        // stale detection reclaims both on the next start.
        expect(existsSync(pidFilePathFor(temporaryRootPath))).toBe(true);
    });
});

describe("diagnostic log lines — the operator-facing report each branch emits", () => {
    // These branches surface themselves ONLY through a log line: the
    // operator's single signal that a lock was taken over, a heartbeat
    // is failing, or a teardown left files behind. Each case captures
    // the global logger and pins channel, level, and wording, so
    // deleting the logging can never ship green.

    test("overwriting a stale foreign lock warns on the Server channel, naming the lock path, the dead pid, and the crashed-or-force-killed cause", async () => {
        writeRawPidFile(temporaryRootPath, "54321\n");
        const recorder = buildRecorder(temporaryRootPath, { signaller: new ScriptedProcessSignaller(false) });

        const capture = installCapturingLogger();

        try
        {
            recorder.assertNoLiveInstance();
            await flushTestLogger();

            const staleWarnings = serverRecords(capture.transport.records(), LogLevel.WARN, "Stale instance lock at");

            expect(staleWarnings.length).toBe(1);
            expect(staleWarnings[0]?.message).toContain(pidFilePathFor(temporaryRootPath));
            expect(staleWarnings[0]?.message).toContain("process 54321 is no longer running");
            expect(staleWarnings[0]?.message).toContain("crashed or was force-killed");
        }
        finally
        {
            capture.restore();
        }
    });

    test("overwriting an own-pid lock warns that a previous in-process teardown was abandoned, naming this process's pid", async () => {
        writeRawPidFile(temporaryRootPath, `${process.pid}\n`);
        const recorder = buildRecorder(temporaryRootPath);

        const capture = installCapturingLogger();

        try
        {
            recorder.assertNoLiveInstance();
            await flushTestLogger();

            const ownPidWarnings = serverRecords(capture.transport.records(), LogLevel.WARN, "already names this process");

            expect(ownPidWarnings.length).toBe(1);
            expect(ownPidWarnings[0]?.message).toContain(`(${process.pid})`);
            expect(ownPidWarnings[0]?.message).toContain("previous in-process teardown was abandoned");
        }
        finally
        {
            capture.restore();
        }
    });

    test("a persistently failing heartbeat reports the first failure at warn and every repeat at debug — a full disk cannot flood the log at warn level", async () => {
        const statusFile = new WriteOnceThenFailStatusFile(temporaryRootPath);
        const recorder = buildRecorder(temporaryRootPath, { statusFile: statusFile, heartbeatIntervalMs: 20 });

        const capture = installCapturingLogger();

        // The capturing logger's root gate defaults to INFO — the repeat
        // records this test exists to see are DEBUG, so open the gate.
        log().setLevel(LogLevel.DEBUG);

        try
        {
            recorder.recordStarted(buildBoundAddress(), () => ({ requestsServed: 0, activeRequests: 0 }));

            const sawRepeatedFailures = await pollUntil(
                () => serverRecords(capture.transport.records(), LogLevel.DEBUG, "failed again").length >= 2,
                2_000
            );

            expect(sawRepeatedFailures).toBe(true);

            // De-duplication: however many refreshes have failed by now,
            // exactly ONE reached warn level.
            const failureWarnings = serverRecords(
                capture.transport.records(),
                LogLevel.WARN,
                "Refreshing the server status snapshot failed"
            );

            expect(failureWarnings.length).toBe(1);
            expect(failureWarnings[0]?.message).toBe("Refreshing the server status snapshot failed.");
            expect(String(failureWarnings[0]?.context["error"])).toContain("disk full");
        }
        finally
        {
            capture.restore();
        }
    });

    test("a heartbeat that recovers and then fails again warns a second time — the de-duplication flag resets on success, so a new failure episode is never demoted to debug", async () => {
        // Write script by attempt: 1 (recordStarted's publish) succeeds,
        // 2–3 fail (warn, then debug), 4 succeeds (recovery resets the
        // flag), 5+ fail (the second episode must open at warn again).
        const statusFile = new ScriptedOutcomeStatusFile(temporaryRootPath, [true, false, false, true, false]);
        const recorder = buildRecorder(temporaryRootPath, { statusFile: statusFile, heartbeatIntervalMs: 20 });

        const capture = installCapturingLogger();

        // The capturing logger's root gate defaults to INFO — the repeat
        // records this test asserts stayed at DEBUG need the gate open.
        log().setLevel(LogLevel.DEBUG);

        try
        {
            recorder.recordStarted(buildBoundAddress(), () => ({ requestsServed: 0, activeRequests: 0 }));

            const sawSecondEpisodeWarn = await pollUntil(
                () => serverRecords(
                    capture.transport.records(),
                    LogLevel.WARN,
                    "Refreshing the server status snapshot failed"
                ).length >= 2,
                2_000
            );

            expect(sawSecondEpisodeWarn).toBe(true);

            // The repeat inside the FIRST episode stayed at debug — the
            // second warn comes from the flag reset, not from repeats
            // being promoted.
            const repeatDebugRecords = serverRecords(capture.transport.records(), LogLevel.DEBUG, "failed again");

            expect(repeatDebugRecords.length >= 1).toBe(true);
        }
        finally
        {
            capture.restore();
        }
    });

    test("when the status write fails AND the pid-lock removal also fails, recordStarted rethrows the original failure and warns that stale detection will reclaim the lock", async () => {
        const recorder = buildRecorder(temporaryRootPath, {
            pidFile: new UnremovablePidFile(temporaryRootPath),
            statusFile: new AlwaysFailingStatusFile(temporaryRootPath),
        });

        const capture = installCapturingLogger();

        try
        {
            // The ORIGINAL status-write failure must propagate — the
            // nested removal failure is demoted to the warn line, never
            // allowed to replace the error that actually broke the start.
            expect(
                () => recorder.recordStarted(buildBoundAddress(), () => ({ requestsServed: 0, activeRequests: 0 }))
            ).toThrow("Simulated status snapshot write failure at publish time.");

            await flushTestLogger();

            const nestedFailureWarnings = serverRecords(
                capture.transport.records(),
                LogLevel.WARN,
                "Removing the instance lock after a failed status write also failed"
            );

            expect(nestedFailureWarnings.length).toBe(1);
            expect(nestedFailureWarnings[0]?.message).toContain("stale detection will reclaim it on the next start");
            expect(String(nestedFailureWarnings[0]?.context["error"])).toContain("permission denied");
        }
        finally
        {
            capture.restore();
        }
    });

    test("a teardown whose file removal fails warns that stale detection will reclaim the files, carrying the removal error", async () => {
        const recorder = buildRecorder(temporaryRootPath, { pidFile: new UnremovablePidFile(temporaryRootPath) });
        recorder.recordStarted(buildBoundAddress(), () => ({ requestsServed: 0, activeRequests: 0 }));

        // Installed after recordStarted so the capture holds only what
        // the teardown itself reports.
        const capture = installCapturingLogger();

        try
        {
            recorder.recordStopped();
            await flushTestLogger();

            const removalWarnings = serverRecords(
                capture.transport.records(),
                LogLevel.WARN,
                "Removing the server instance files failed"
            );

            expect(removalWarnings.length).toBe(1);
            expect(removalWarnings[0]?.message).toContain("stale detection will reclaim them on the next start");
            expect(String(removalWarnings[0]?.context["error"])).toContain("permission denied");
        }
        finally
        {
            capture.restore();
        }
    });
});
