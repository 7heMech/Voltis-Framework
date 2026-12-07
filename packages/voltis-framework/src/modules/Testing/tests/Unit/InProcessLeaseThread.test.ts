import { describe, expect, test } from "bun:test";

import { LeaseKeeper } from "@voltis/modules/Queue/Worker/LeaseKeeper";
import { LeaseThread } from "@voltis/modules/Queue/Worker/LeaseThread";
import type { LeaseThreadStart } from "@voltis/modules/Queue/Worker/Types/LeaseThreadMessage";
import { InProcessLeaseThread } from "@voltis/modules/Testing/Internal/Queue/InProcessLeaseThread";
import { InProcessLeaseThreads } from "@voltis/modules/Testing/Internal/Queue/InProcessLeaseThreads";
import { ScriptedLeaseRenewer } from "@voltis/modules/Testing/Internal/Queue/ScriptedLeaseRenewer";

/**
 * The in-process lease thread the worker suites start in place of a real
 * one. It must behave as a real thread does from the worker's side: one
 * start report, then running reports, and an exit after every report it
 * sent; a death that leaves nothing renewing; and a kill recorded rather
 * than made. A helper that delivered an exit before the `closed` report, or
 * kept renewing after its death, would make a worker look right when it is
 * not.
 */

const LEASE_MS = 30;

/** The grace period the helper's threads are started with (`worker.blockedThreadGrace`). */
const GRACE_MS = 7_000;

const LEASE = { jobId: "0197c0de-0000-7000-8000-000000000001", workerId: "worker-a" };

/** What a worker starts its thread with, for a store the renewer stands in for. */
function threadStart(): LeaseThreadStart
{
    return {
        kind: LeaseThread.WORKER_DATA_KIND,
        plan: InProcessLeaseThreads.planFor("worker-a"),
        leaseMs: LEASE_MS,
        blockedThreadGraceMs: GRACE_MS,
    };
}

/** Starts one thread through `threads`, and waits for its first report. */
async function startedThread(threads: InProcessLeaseThreads): Promise<InProcessLeaseThread>
{
    const thread = threads.starter(threadStart()) as InProcessLeaseThread;

    await InProcessLeaseThread.afterPendingReports();

    return thread;
}

describe("InProcessLeaseThread", () =>
{
    test("a thread opens its renewer and reports ready, then renews a kept lease every third of the lease", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await startedThread(threads);

        expect(thread.reports).toEqual([{ type: "ready" }]);
        expect(threads.renewer.opens).toBe(1);

        thread.postMessage({ type: "renew", lease: LEASE, jobName: "NoteJob", deadline: null });
        await InProcessLeaseThread.afterPendingReports();
        await threads.advance(10);
        await threads.advance(10);

        expect(threads.renewer.renewals).toEqual([LEASE, LEASE]);
        expect(thread.instructionsOf("renew")).toHaveLength(1);
    });

    test("a thread whose renewer cannot open reports start-failed, then exits with 1, the report first", async () =>
    {
        const threads = new InProcessLeaseThreads({ renewer: new ScriptedLeaseRenewer({ openFailure: new Error("connection refused") }) });
        const thread = threads.starter(threadStart()) as InProcessLeaseThread;
        const heard: string[] = [];

        thread.on("message", (report) => heard.push(report.type));
        thread.on("exit", (exitCode) => heard.push(`exit ${exitCode}`));

        expect(await thread.exited).toBe(1);
        expect(heard).toEqual(["start-failed", "exit 1"]);
        expect(thread.reports).toEqual([{ type: "start-failed", reason: "connection refused" }]);
    });

    test("a closed thread reports closed, then exits with 0, after every report it sent, and holds no timer", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await startedThread(threads);
        const heard: string[] = [];

        thread.on("message", (report) => heard.push(report.type));
        thread.on("exit", (exitCode) => heard.push(`exit ${exitCode}`));
        thread.postMessage({ type: "renew", lease: LEASE, jobName: "NoteJob", deadline: { phase: "attempt", inMs: 1_000 } });
        thread.postMessage({ type: "close" });

        expect(await thread.exited).toBe(0);
        expect(heard).toEqual(["closed", "exit 0"]);
        expect(threads.renewer.closes).toBe(1);
        expect(threads.timers.active()).toEqual([]);
    });

    test("a thread past a deadline writes its line and records the kill, rather than end the runner", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await startedThread(threads);

        thread.postMessage({ type: "renew", lease: LEASE, jobName: "SpinJob", deadline: { phase: "attempt", inMs: 100 } });
        await InProcessLeaseThread.afterPendingReports();
        await threads.advance(100 + GRACE_MS - 1);

        expect(thread.kills).toBe(0);

        await threads.advance(1);

        expect(thread.kills).toBe(1);
        expect(thread.lastLines).toHaveLength(1);
        expect(thread.lastLines[0]).toContain(`Job 'SpinJob' (${LEASE.jobId}) is still running`);
    });

    test("a thread that dies with an exit cancels its timers, renews nothing more, and the worker hears the exit", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const thread = await startedThread(threads);
        const exitCodes: number[] = [];

        thread.on("exit", (exitCode) => exitCodes.push(exitCode));
        thread.postMessage({ type: "renew", lease: LEASE, jobName: "NoteJob", deadline: { phase: "attempt", inMs: 1_000 } });
        await InProcessLeaseThread.afterPendingReports();
        thread.die({ kind: "exit", exitCode: 7 });
        await threads.advance(LEASE_MS * 10);

        expect(exitCodes).toEqual([7]);
        expect(threads.renewer.renewals).toEqual([]);
        expect(threads.timers.active()).toEqual([]);
        // An instruction after the death reaches no thread, but is still recorded.
        thread.postMessage({ type: "stop", jobId: LEASE.jobId });
        expect(thread.instructionsOf("stop")).toHaveLength(1);
    });

    test("a thread that dies with an error emits the error, with its message", async () =>
    {
        const thread = await startedThread(new InProcessLeaseThreads());
        const errors: string[] = [];

        thread.on("error", (threadError) => errors.push(threadError.message));
        thread.die({ kind: "error", message: "out of memory" });

        expect(errors).toEqual(["out of memory"]);
    });

    test("a silent thread opens nothing and reports nothing, as one hanging at its start", async () =>
    {
        const threads = new InProcessLeaseThreads({ areSilent: true });
        const thread = await startedThread(threads);

        expect(thread.reports).toEqual([]);
        expect(threads.renewer.opens).toBe(0);
        expect(await thread.exited).toBe(null);
    });

    test("a LeaseKeeper started over it is ready, keeps a lease while its work runs, and stops renewing once it returns", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const keeper = new LeaseKeeper({
            connectionName: "database",
            plan: threadStart().plan,
            leaseMs: LEASE_MS,
            blockedThreadGraceMs: GRACE_MS,
            renewOnMainThread: async () => "settled",
            startThread: threads.starter,
            events: { onLeaseLost: () => {}, onRenewalFailed: () => {}, onThreadLost: () => {}, onThreadClosed: () => {} },
        });

        await keeper.start();

        expect(threads.latest().isUnrefed).toBe(true);

        await keeper.keepWhile(LEASE, "NoteJob", null, async () =>
        {
            await InProcessLeaseThread.afterPendingReports();
            await threads.advance(10);
        });
        await InProcessLeaseThread.afterPendingReports();
        await threads.advance(100);

        expect(threads.renewer.renewals).toEqual([LEASE]);
        expect(threads.latest().instructionsOf("stop")).toEqual([{ type: "stop", jobId: LEASE.jobId }]);
        expect(threads.timers.active()).toEqual([]);

        keeper.close();

        expect(await threads.latest().exited).toBe(0);
    });

    test("planFor() is a whole renewal plan whose store cannot be reached, so a thread that opened it would fail loud", () =>
    {
        const plan = InProcessLeaseThreads.planFor("worker-a");

        expect(plan.connection.target.host).toBe("scripted-renewer.invalid");
        expect([plan.jobIdParameterIndex, plan.workerIdParameterIndex, plan.reservedUntilParameterIndex, plan.renewedAtParameterIndex])
            .toEqual([0, 1, 2, 3]);
    });

    test("latest() with nothing started fails, naming that no thread was started", () =>
    {
        expect(() => new InProcessLeaseThreads().latest()).toThrow("No lease thread has been started.");
    });
});
