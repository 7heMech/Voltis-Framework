import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { DetachedQueueLauncher } from "#voltis/modules/Console/QueueControl/DetachedQueueLauncher";
import { QueueStartCheck } from "#voltis/modules/Console/QueueControl/QueueStartCheck";
import type { QueueStartCheckReport } from "#voltis/modules/Console/QueueControl/QueueStartCheck";
import type { ResolvedEntry } from "#voltis/modules/Console/ServerControl/EntryResolver";
import { QueueCaptureLog } from "#voltis/modules/Queue/Supervisor/QueueCaptureLog";
import type { QueueStartOptions } from "#voltis/modules/Queue/Supervisor/Types/QueueStartOptions";
import { ProcessSignaller } from "#voltis/modules/Server/Instance/ProcessSignaller";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { CaptureLogSeeder } from "#voltis/modules/Testing/Internal/Console/CaptureLogSeeder";
import { LowestFreeDescriptorProbe } from "#voltis/modules/Testing/Internal/Process/LowestFreeDescriptorProbe";
import { PromiseSettlement } from "#voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";

/**
 * The check `queue:restart` runs before it stops the running workers: it
 * runs `queue:work --check` from the entry the new workers will run, with
 * their options, and waits for it to exit. Exit 0 lets the restart go on;
 * anything else, or no exit in time, stops the restart with the running
 * workers still taking jobs. A check that passed a failure, or hung the
 * restart, would leave the queue with no worker, or no answer.
 *
 * `QueueStartCheck` spawns the check for real, so each case gives it a
 * stand-in entry in a temp app root: a small script that plays a check
 * that passes, fails, ends by a signal, or never exits. The stand-ins
 * write with `writeSync`, so their output is in the capture log before
 * they exit or are killed.
 */

/** The file a stand-in that never exits writes its pid to, in the app root it runs from. */
const STAND_IN_PID_FILE: string = "stand-in.pid";

/** Long enough for a stand-in to start and write, short enough to keep the case quick. */
const SHORT_CHECK_TIMEOUT_MS: number = 400;

const STAND_IN_IMPORTS: string = "import { writeFileSync, writeSync } from \"node:fs\";\n";

/** Exits 0, having written what it was started with, so a case can read how the check was run. */
const PASSING_CHECK: string = STAND_IN_IMPORTS +
    "writeSync(1, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), execPath: process.execPath }) + \"\\n\");\n";

/** Writes to stdout and then stderr, as a worker that boots and then refuses its connection does, and exits with `exitCode`. */
function failingCheckExitingWith(exitCode: number): string
{
    return STAND_IN_IMPORTS +
        "writeSync(1, \"Booting the app to check the worker can start.\\n\");\n" +
        "writeSync(2, \"The queue connection 'reports' is not declared in config/queue.ts.\\n\");\n" +
        `process.exit(${exitCode});\n`;
}

/** Writes, then ends itself with `signalName`, which it has no handler for, so it never exits with a code. */
function checkEndedBy(signalName: "SIGKILL" | "SIGTERM"): string
{
    return STAND_IN_IMPORTS +
        "writeSync(1, \"About to be ended by a signal.\\n\");\n" +
        `process.kill(process.pid, ${JSON.stringify(signalName)});\n`;
}

/**
 * Ignores SIGTERM, records its pid, and never exits, as an entry whose
 * lease thread never hands over does: only SIGKILL ends it.
 */
const HANGING_CHECK: string = STAND_IN_IMPORTS +
    "process.on(\"SIGTERM\", () => { writeSync(1, \"SIGTERM was ignored.\\n\"); });\n" +
    `writeFileSync(${JSON.stringify(STAND_IN_PID_FILE)}, String(process.pid));\n` +
    "writeSync(1, \"Waiting for the lease thread to hand over.\\n\");\n" +
    "setInterval(() => {}, 1_000);\n";

const NO_OPTIONS: QueueStartOptions = { workers: 1, connection: null, queues: null, maxJobs: null, maxSeconds: null };

let appRoot: string;

function writeStandInEntry(fileName: string, source: string): ResolvedEntry
{
    const absolutePath = joinPath(appRoot, fileName);

    writeFileSync(absolutePath, source, "utf-8");

    return { absolutePath: absolutePath, relativePath: fileName };
}

/** Narrows a report to one outcome, failing the case naming the outcome that arrived instead. */
function expectOutcome<Outcome extends QueueStartCheckReport["outcome"]>(
    report: QueueStartCheckReport,
    outcome: Outcome
): Extract<QueueStartCheckReport, { outcome: Outcome }>
{
    expect(report.outcome).toBe(outcome);

    if (report.outcome !== outcome)
    {
        throw new Error(`Expected a '${outcome}' report, got '${report.outcome}'.`);
    }

    // The check above proves the outcome; TypeScript cannot narrow a
    // union through a generic comparison, so the cast states it.
    return report as Extract<QueueStartCheckReport, { outcome: Outcome }>;
}

/** The pid a hanging stand-in recorded, or `null` when it never got that far. */
function recordedStandInPid(): number | null
{
    const pidPath = joinPath(appRoot, STAND_IN_PID_FILE);

    return existsSync(pidPath) ? Number(readFileSync(pidPath, "utf-8")) : null;
}

describe("QueueStartCheck", () =>
{
    beforeEach(async () =>
    {
        appRoot = await mkdtemp(joinPath(tmpdir(), "voltis-queue-start-check-"));
    });

    afterEach(async () =>
    {
        // A stand-in the check failed to kill must not outlive its case.
        const standInPid = recordedStandInPid();

        if (standInPid !== null && new ProcessSignaller().isAlive(standInPid))
        {
            process.kill(standInPid, "SIGKILL");
        }

        await rm(appRoot, { recursive: true, force: true });
    });

    test("a check that exits 0 can start, and it ran queue:work --check with no colour and the new workers' options, under this bun, from the app root", async () =>
    {
        const entry = writeStandInEntry("main.ts", PASSING_CHECK);
        const captureLog = new QueueCaptureLog(appRoot);

        const report = await new QueueStartCheck({ basePath: appRoot }).check({
            entry: entry,
            startOptions: { workers: 3, connection: "reports", queues: "high,low", maxJobs: 50, maxSeconds: 3_600 },
            timeoutMs: 10_000,
        });

        expect(report).toEqual({ outcome: "can-start" });

        // The capture log, created for the check, holds what it was run with.
        const recorded = JSON.parse(readFileSync(captureLog.path, "utf-8")) as {
            readonly argv: readonly string[];
            readonly cwd: string;
            readonly execPath: string;
        };

        expect(recorded.argv).toEqual([
            "queue:work",
            "--check",
            "--no-ansi",
            "--connection=reports",
            "--queue=high,low",
            "--max-jobs=50",
            "--max-seconds=3600",
        ]);
        expect(realpathSync(recorded.cwd)).toBe(realpathSync(appRoot));
        expect(recorded.execPath).toBe(process.execPath);
    });

    test("options left at their defaults add no flag, and the worker count is never passed, since the check starts one worker", async () =>
    {
        const entry = writeStandInEntry("main.ts", PASSING_CHECK);

        const report = await new QueueStartCheck({ basePath: appRoot }).check({
            entry: entry,
            startOptions: { ...NO_OPTIONS, workers: 4 },
            timeoutMs: 10_000,
        });

        expect(report.outcome).toBe("can-start");
        expect(JSON.parse(readFileSync(new QueueCaptureLog(appRoot).path, "utf-8")).argv).toEqual([
            "queue:work",
            "--check",
            "--no-ansi",
        ]);
    });

    test("a check that exits 1 cannot start, with its exit code, and the tail holds its stdout and its stderr, in order, from this check only", async () =>
    {
        const entry = writeStandInEntry("main.ts", failingCheckExitingWith(1));
        const captureLog = new QueueCaptureLog(appRoot);

        // The emoji makes the earlier output's byte length differ from its
        // UTF-16 length, so an offset taken in the wrong unit would show
        // part of it.
        CaptureLogSeeder.seed(captureLog, "an earlier start's output \u{1F642}\n");

        const report = expectOutcome(
            await new QueueStartCheck({ basePath: appRoot }).check({ entry: entry, startOptions: NO_OPTIONS, timeoutMs: 10_000 }),
            "cannot-start"
        );

        expect(report.ending).toEqual({ kind: "exited", exitCode: 1 });
        expect(report.captureTail).toBe(
            "Booting the app to check the worker can start.\n" +
            "The queue connection 'reports' is not declared in config/queue.ts."
        );
        expect(report.capturePath).toBe(captureLog.path);
    });

    test.each([2, 78, 255])("a check that exits %p cannot start, carrying that code as it is", async (exitCode) =>
    {
        const entry = writeStandInEntry("main.ts", failingCheckExitingWith(exitCode));

        const report = expectOutcome(
            await new QueueStartCheck({ basePath: appRoot }).check({ entry: entry, startOptions: NO_OPTIONS, timeoutMs: 10_000 }),
            "cannot-start"
        );

        expect(report.ending).toEqual({ kind: "exited", exitCode: exitCode });
    });

    test.each(["SIGKILL", "SIGTERM"] as const)("a check ended by %s cannot start, carrying that signal and no exit code, since it never exited with one, and its output is in the tail", async (signalName) =>
    {
        const entry = writeStandInEntry("main.ts", checkEndedBy(signalName));

        const report = expectOutcome(
            await new QueueStartCheck({ basePath: appRoot }).check({ entry: entry, startOptions: NO_OPTIONS, timeoutMs: 10_000 }),
            "cannot-start"
        );

        expect(report.ending).toEqual({ kind: "signalled", signal: signalName });
        expect(report.captureTail).toBe("About to be ended by a signal.");
    });

    test("an entry that no longer compiles cannot start, and the tail shows the runtime's error naming the entry", async () =>
    {
        const entry = writeStandInEntry("main.ts", "this is not ( valid TypeScript\n");

        const report = expectOutcome(
            await new QueueStartCheck({ basePath: appRoot }).check({ entry: entry, startOptions: NO_OPTIONS, timeoutMs: 10_000 }),
            "cannot-start"
        );

        expect(report.ending).toEqual({ kind: "exited", exitCode: 1 });
        expect(report.captureTail).toContain("error:");
        expect(report.captureTail).toContain("main.ts");
    });

    test("a check that does not exit in time is SIGKILLed, though it ignores SIGTERM, and timed-out names the wait and shows how far it got", async () =>
    {
        const entry = writeStandInEntry("main.ts", HANGING_CHECK);

        const report = expectOutcome(
            await new QueueStartCheck({ basePath: appRoot }).check({
                entry: entry,
                startOptions: NO_OPTIONS,
                timeoutMs: SHORT_CHECK_TIMEOUT_MS,
            }),
            "timed-out"
        );
        const standInPid = recordedStandInPid();

        expect(report.waitedMs).toBe(SHORT_CHECK_TIMEOUT_MS);
        expect(report.captureTail).toBe("Waiting for the lease thread to hand over.");
        expect(report.capturePath).toBe(new QueueCaptureLog(appRoot).path);

        // The stand-in started, and is gone by the time the report is
        // back, though it ignores SIGTERM.
        expect(standInPid).not.toBeNull();
        expect(new ProcessSignaller().isAlive(standInPid ?? 0)).toBe(false);
    });

    test("the capture log's descriptor is closed once the check is spawned, so the same descriptor number is free again", async () =>
    {
        const entry = writeStandInEntry("main.ts", PASSING_CHECK);
        const captureLog = new QueueCaptureLog(appRoot);

        // The check's own capture descriptor receives the number recorded
        // now, and a leaked descriptor would still hold it.
        const descriptorProbe = LowestFreeDescriptorProbe.record(() => captureLog.openForAppend());

        await new QueueStartCheck({ basePath: appRoot }).check({ entry: entry, startOptions: NO_OPTIONS, timeoutMs: 10_000 });

        descriptorProbe.expectFreeAgain("an append after the check\n");
    });

    // Regression: a window the wait refuses was found out only after the
    // spawn, leaving the check process running with nothing watching it.
    test.each([
        ["NaN", Number.NaN],
        ["a negative wait", -1],
        ["a fraction of a millisecond", 1.5],
        ["a wait past the timer ceiling", PromiseSettlement.MAX_WINDOW_MS + 1],
    ])("regression: a check window of %s is refused before the check is spawned", async (_, timeoutMs) =>
    {
        const entry = writeStandInEntry("main.ts", PASSING_CHECK);
        const captureLog = new QueueCaptureLog(appRoot);

        const failure = await FailureCapture.rejection(async () => await new QueueStartCheck({ basePath: appRoot }).check({
            entry: entry,
            startOptions: NO_OPTIONS,
            timeoutMs: timeoutMs,
        }), RangeError);

        expect(failure.message).toContain("timeoutMs must be a whole number of milliseconds");
        expect(existsSync(captureLog.path)).toBe(false);
        expect(recordedStandInPid()).toBeNull();
    });

    test("by default the check waits as long as a start waits for its workers, since it boots the app as each of them does", () =>
    {
        expect(QueueStartCheck.CHECK_TIMEOUT_MS).toBe(DetachedQueueLauncher.START_READINESS_TIMEOUT_MS);
    });
});
