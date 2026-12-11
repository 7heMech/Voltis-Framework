import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { Clock } from "#voltis/modules/DateTime/Clock";
import { FrozenClock } from "#voltis/modules/DateTime/FrozenClock";
import { Instant } from "#voltis/modules/DateTime/Instant";
import { SystemClock } from "#voltis/modules/DateTime/SystemClock";
import { WorkerSlotState } from "#voltis/modules/Queue/Enums/WorkerSlotState";
import { QueueCaptureLog } from "#voltis/modules/Queue/Supervisor/QueueCaptureLog";
import { QueuePidFile } from "#voltis/modules/Queue/Supervisor/QueuePidFile";
import { QueueStatusFile } from "#voltis/modules/Queue/Supervisor/QueueStatusFile";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { QueueInstanceFiles } from "#voltis/modules/Testing/Internal/Queue/QueueInstanceFiles";
import { TestQueueSnapshots } from "#voltis/modules/Testing/Internal/Queue/TestQueueSnapshots";

/**
 * How the queue's process suites read a supervisor's instance files from
 * an app root: what each read answers when the file is there or absent,
 * that a status file holding something no supervisor writes fails the
 * case naming why, never reading as absent, and the worker pids, which must
 * never be made up for a slot with no worker, since a signal sent to pid
 * 0 reaches the test runner's whole process group. Each case writes the
 * files in a temporary root of its own, through the classes the
 * supervisor writes them with, under a frozen clock, since a snapshot's
 * heartbeat is read from the framework clock.
 */

let applicationRoot: string;

function writeFileCreatingDirectory(absolutePath: string, contents: string): void
{
    mkdirSync(dirnamePath(absolutePath), { recursive: true });
    writeFileSync(absolutePath, contents, "utf-8");
}

beforeEach(() =>
{
    Clock.bind(new FrozenClock(Instant.fromIso("2026-11-12T10:00:00.000Z")));
    applicationRoot = mkdtempSync(joinPath(tmpdir(), "voltis-queue-instance-files-"));
});

afterEach(() =>
{
    rmSync(applicationRoot, { recursive: true, force: true });
    Clock.bind(new SystemClock());
});

describe("QueueInstanceFiles", () =>
{
    describe("statusOf() and requireStatusOf()", () =>
    {
        test("read the status file the supervisor wrote, as the commands read it", () =>
        {
            const snapshot = TestQueueSnapshots.of({
                startOptions: { ...TestQueueSnapshots.START_OPTIONS, workers: 2 },
                workers: [TestQueueSnapshots.worker(1), TestQueueSnapshots.worker(2)],
            });

            new QueueStatusFile(applicationRoot).write(snapshot);

            expect(QueueInstanceFiles.statusOf(applicationRoot)).toEqual(snapshot);
            expect(QueueInstanceFiles.requireStatusOf(applicationRoot)).toEqual(snapshot);
        });

        test("statusOf() is null when there is no status file, and requireStatusOf() fails naming where it looked", () =>
        {
            const statusPath = new QueueStatusFile(applicationRoot).path;
            const failure = FailureCapture.thrown(() => QueueInstanceFiles.requireStatusOf(applicationRoot), Error);

            expect(QueueInstanceFiles.statusOf(applicationRoot)).toBeNull();
            expect(failure.message).toBe(`The queue status file at '${statusPath}' is missing.`);
        });

        test("a status file holding what no supervisor writes fails the case naming the path and the field refused, rather than reading as absent", () =>
        {
            // A suite polling for a status must never take a file the commands
            // refuse for one not written yet.
            const statusPath = new QueueStatusFile(applicationRoot).path;

            writeFileCreatingDirectory(statusPath, JSON.stringify({ ...TestQueueSnapshots.of(), pid: -3 }));

            const expectedMessage = `The queue status file at '${statusPath}' cannot be read: its 'pid' must be a process id: ` +
                "a whole number from 1 to 9007199254740991.";

            expect(FailureCapture.thrown(() => QueueInstanceFiles.statusOf(applicationRoot), Error).message).toBe(expectedMessage);
            expect(FailureCapture.thrown(() => QueueInstanceFiles.requireStatusOf(applicationRoot), Error).message).toBe(expectedMessage);
        });

        test("a status file that is not JSON at all fails the case too, saying so", () =>
        {
            writeFileCreatingDirectory(new QueueStatusFile(applicationRoot).path, "{ \"pid\": 12");

            expect(() => QueueInstanceFiles.statusOf(applicationRoot)).toThrow("cannot be read: its contents are not valid JSON.");
        });
    });

    describe("lockPidOf()", () =>
    {
        test("is the pid the supervisor's lock names", () =>
        {
            new QueuePidFile(applicationRoot).write(31_337);

            expect(QueueInstanceFiles.lockPidOf(applicationRoot)).toBe(31_337);
        });

        test("is null when there is no lock", () =>
        {
            expect(QueueInstanceFiles.lockPidOf(applicationRoot)).toBeNull();
        });

        test.each([
            ["a word", "supervisor\n"],
            ["zero", "0\n"],
            ["a negative number", "-12\n"],
            ["a number past the safe integers", "9007199254740993\n"],
        ])("is null for a lock holding %s, which names no process", (_, lockContents) =>
        {
            writeFileCreatingDirectory(new QueuePidFile(applicationRoot).path, lockContents);

            expect(QueueInstanceFiles.lockPidOf(applicationRoot)).toBeNull();
        });
    });

    describe("captureLogTextOf()", () =>
    {
        test("is empty before anything has written to the capture log", () =>
        {
            expect(QueueInstanceFiles.captureLogTextOf(applicationRoot)).toBe("");
        });

        test("is everything the capture log holds, decoded as UTF-8, astral characters included", () =>
        {
            const captureText = "The queue supervisor started.\nworker 1 \u{1F642} ready\n";

            writeFileCreatingDirectory(new QueueCaptureLog(applicationRoot).path, captureText);

            expect(QueueInstanceFiles.captureLogTextOf(applicationRoot)).toBe(captureText);
        });
    });

    describe("captureLogSizeOf() and captureLogTextAfter()", () =>
    {
        test("the size is 0 and the text after it is empty before anything has written to the capture log", () =>
        {
            expect(QueueInstanceFiles.captureLogSizeOf(applicationRoot)).toBe(0);
            expect(QueueInstanceFiles.captureLogTextAfter(applicationRoot, 0)).toBe("");
        });

        // Regression: the text after a size in bytes was cut from the decoded
        // text, so each character of more than one byte before the cut moved
        // it on, and the first characters of the later run were lost.
        test("regression: the text after a size read earlier is what was written since, though what came before holds multi-byte characters", () =>
        {
            const capturePath = new QueueCaptureLog(applicationRoot).path;
            const earlierText = "An earlier start's output \u{1F642} \u00E9\u00E9\n";

            writeFileCreatingDirectory(capturePath, earlierText);

            const sizeBefore = QueueInstanceFiles.captureLogSizeOf(applicationRoot);

            writeFileCreatingDirectory(capturePath, `${earlierText}The start check passed.\n`);

            expect(sizeBefore).toBe(Buffer.byteLength(earlierText, "utf8"));
            expect(QueueInstanceFiles.captureLogTextAfter(applicationRoot, sizeBefore)).toBe("The start check passed.\n");
        });
    });

    describe("workerPidsOf() and workerPidIn()", () =>
    {
        test("workerPidsOf() is every slot's worker pid, in slot order", () =>
        {
            const snapshot = TestQueueSnapshots.of({
                workers: [
                    TestQueueSnapshots.worker(1, { pid: 501 }),
                    TestQueueSnapshots.worker(2, { pid: 502 }),
                    TestQueueSnapshots.worker(3, { pid: 503 }),
                ],
            });

            expect(QueueInstanceFiles.workerPidsOf(snapshot)).toEqual([501, 502, 503]);
        });

        test("workerPidsOf() is empty for a supervisor with no slots", () =>
        {
            expect(QueueInstanceFiles.workerPidsOf(TestQueueSnapshots.of({ workers: [] }))).toEqual([]);
        });

        test("workerPidsOf() fails for a snapshot with a slot that has no worker, rather than leave it out or make up a pid", () =>
        {
            const snapshot = TestQueueSnapshots.of({
                workers: [
                    TestQueueSnapshots.worker(1, { pid: 501 }),
                    TestQueueSnapshots.worker(2, { pid: null, state: WorkerSlotState.Failing }),
                ],
            });
            const failure = FailureCapture.thrown(() => QueueInstanceFiles.workerPidsOf(snapshot), Error);

            expect(failure.message).toStartWith("Slot 2 has no worker running: ");
        });

        test("workerPidIn() is the slot's worker pid, and fails naming the slot when it has none", () =>
        {
            expect(QueueInstanceFiles.workerPidIn(TestQueueSnapshots.worker(4, { pid: 777 }))).toBe(777);
            expect(() => QueueInstanceFiles.workerPidIn(TestQueueSnapshots.worker(4, { pid: null }))).toThrow(
                "Slot 4 has no worker running: "
            );
        });
    });
});
