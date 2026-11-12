import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { dirname } from "node:path";

import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { InProcessLeaseThread } from "@voltis/modules/Testing/Internal/Queue/InProcessLeaseThread";
import { InProcessQueueWorker } from "@voltis/modules/Testing/Internal/Queue/InProcessQueueWorker";

/**
 * The in-process worker the worker suites run: a real `QueueWorker` over a
 * memory store, a real job kernel over the queue's live fixture, and lease
 * threads run in-process. These cases prove the parts are joined the way
 * `queue:work` joins them, so a worker case that passes here is a worker
 * that took, ran and settled the job, through its lease thread.
 */

afterEach(async () =>
{
    await InProcessQueueWorker.removeAll();
});

describe("InProcessQueueWorker", () =>
{
    test("a queued Probe job is taken, run and finished, its note written, its lease kept through the thread and then let go", async () =>
    {
        const harness = await InProcessQueueWorker.create({ maxJobs: 1 });
        const queued = await harness.push("NoteJob", "note", { label: "first" });

        expect(await harness.run()).toEqual({ reason: "max-jobs" });
        expect(harness.notes("note").map((note) => note["label"])).toEqual(["first"]);
        expect(harness.driver.finishedJobs().map((finished) => finished.envelope.id)).toEqual([queued.id]);

        const thread = harness.threads.latest();

        // The thread hears its last instructions after the worker returns.
        expect(await thread.exited).toBe(0);
        expect(thread.instructionsOf("renew").map((instruction) => instruction.lease.jobId)).toEqual([queued.id]);
        expect(thread.instructionsOf("stop").map((instruction) => instruction.jobId)).toEqual([queued.id]);
        expect(thread.instructionsOf("close")).toHaveLength(1);
        expect(harness.threads.timers.active()).toEqual([]);
    });

    test("a job that fails with attempts left goes back with its error, and the next attempt reads it", async () =>
    {
        const harness = await InProcessQueueWorker.create({ maxJobs: 3 });

        await harness.push("FailTwiceJob", "fails", {}, { backoff: { kind: "fixed", everyMs: 10 } });

        expect(await harness.run()).toEqual({ reason: "max-jobs" });
        expect(harness.notes("fails").map((note) => [note["attempt"], note["previousError"]])).toEqual([
            [1, null],
            [2, "fails on attempt 1"],
            [3, "fails on attempt 2"],
        ]);
        expect(harness.driver.finishedJobs()).toHaveLength(1);
    });

    test("the worker logs on the Queue channel through the logger the harness installed", async () =>
    {
        const harness = await InProcessQueueWorker.create({ maxJobs: 1 });

        await harness.push("NoteJob", "logged", { label: "logged" });
        await harness.run();

        const messages = (await harness.queueRecords()).map((record) => record.message);

        expect(messages).toContain("The queue worker is taking jobs.");
    });

    test("removeAll() stops a worker still running, removes the note files and puts back the logger the harness replaced", async () =>
    {
        const loggerBefore = ensureTestLoggerBootstrapped();
        const harness = await InProcessQueueWorker.create();

        await harness.push("NoteJob", "removed", { label: "removed" });

        const ending = harness.run();

        await harness.whenTakingJobs();

        expect(getGlobalLogger()).not.toBe(loggerBefore);

        await InProcessQueueWorker.removeAll();

        expect(await ending).toEqual({ reason: "stopped" });
        await InProcessLeaseThread.afterPendingReports();
        expect(existsSync(dirname(harness.noteFile("removed")))).toBe(false);
        expect(getGlobalLogger()).toBe(loggerBefore);
    });

    test("two harnesses over one store reserve under ids of their own, so a lease fence tells them apart", async () =>
    {
        const first = await InProcessQueueWorker.create({ maxJobs: 1, workerId: "first-host:1:0197c0ffee01" });
        const second = await InProcessQueueWorker.create({ maxJobs: 1, workerId: "second-host:2:0197c0ffee02", driver: first.driver });

        await first.push("NoteJob", "first", { label: "first" });

        expect(await first.run()).toEqual({ reason: "max-jobs" });
        expect(first.threads.latest().instructionsOf("renew").map((instruction) => instruction.lease.workerId))
            .toEqual(["first-host:1:0197c0ffee01"]);

        await first.push("NoteJob", "second", { label: "second" });

        expect(await second.run()).toEqual({ reason: "max-jobs" });
        expect(second.threads.latest().instructionsOf("renew").map((instruction) => instruction.lease.workerId))
            .toEqual(["second-host:2:0197c0ffee02"]);
    });

    test("logLevel lets the captured logger keep the worker's debug lines, which the default info level drops", async () =>
    {
        const harness = await InProcessQueueWorker.create({ maxJobs: 1, logLevel: LogLevel.DEBUG });

        await harness.push("NoteJob", "debug", { label: "debug" });
        await harness.run();

        expect((await harness.queueRecords(LogLevel.DEBUG)).length).toBeGreaterThan(0);
    });

    test("removeAll() waits for a worker still running a job to stop, so it logs nothing after its logger is put back", async () =>
    {
        const harness = await InProcessQueueWorker.create();

        await harness.push("SleepJob", "sleeping", { sleepMs: 60_000 });

        const ending = harness.run();
        let hasEnded = false;

        void ending.then(() =>
        {
            hasEnded = true;
        });
        await waitUntil(() => harness.notes("sleeping").length > 0, "the sleeping job to start", 2_000);
        await InProcessQueueWorker.removeAll();

        expect(hasEnded).toBe(true);
        expect(await ending).toEqual({ reason: "stopped" });
    });

    test("classKeyOf() names a fixture job by the key a queued row would carry", async () =>
    {
        const harness = await InProcessQueueWorker.create();

        expect(harness.classKeyOf("NoteJob")).toEndWith("modules/Probe/Application/Jobs/NoteJob.ts#NoteJob");
    });
});
