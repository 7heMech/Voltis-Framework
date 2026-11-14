import { afterEach, describe, expect, test } from "bun:test";

import type { JobLease } from "@voltis/modules/Queue/Types/JobLease";
import { LeaseKeeper } from "@voltis/modules/Queue/Worker/LeaseKeeper";
import type { LeaseKeeperEvents } from "@voltis/modules/Queue/Worker/LeaseKeeper";
import type { ThreadDeadline } from "@voltis/modules/Queue/Worker/Types/ThreadDeadline";
import { GarbageCollectionProbe } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import type { LabelledReference } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import { InProcessLeaseThread } from "@voltis/modules/Testing/Internal/Queue/InProcessLeaseThread";
import { InProcessLeaseThreads } from "@voltis/modules/Testing/Internal/Queue/InProcessLeaseThreads";

/**
 * A worker keeps one `LeaseKeeper` for its whole life and passes it every
 * job's work through `keepWhile()`, so once that work has settled the
 * keeper may hold nothing of it: not the work itself, the promise it
 * returned, what it answered, or what it closed over, which for a real
 * worker is the job's reservation, with its envelope and payload, and the
 * attempt request. A leak here grows with every job a worker runs.
 *
 * The case keeps several leases in turn, each renewed once on the
 * keeper's thread while its work runs, and asks about every run but the
 * last, since the runtime may still hold what the most recent work
 * touched. The thread is a real `LeaseThread` run in-process
 * (`InProcessLeaseThreads`), which records every instruction the keeper
 * posts, leases included, so the lease objects themselves are not asked
 * about: a real thread is sent copies.
 */

/**
 * How long the probe waits for the earlier runs' objects to go. In the
 * whole slow suite a JIT compilation has held the most recent work's
 * objects for thirteen seconds though nothing leaked, so the window is
 * more than twice that; a leak still fails, once the window closes.
 */
const COLLECTION_WINDOW_MS = 30_000;

/** Longer than the probe's window, so a leak fails on its assertion rather than the runner's timeout. */
const LEAK_CASE_TIMEOUT_MS = 40_000;

/** How many leases the case keeps, one after another. */
const RUNS = 5;

/** A lease whose renewal interval on the thread, a third of it, is 10 ms on the manual clock. */
const LEASE_MS = 30;

/** A third of {@link LEASE_MS}: how far the manual clock moves for one renewal on the thread. */
const RENEWAL_INTERVAL_MS = 10;

const WORKER_ID = "worker-a";

const ATTEMPT_DEADLINE: ThreadDeadline = { phase: "attempt", inMs: 5_000 };

/** Every keeper the case built, closed after it, so no thread outlives it. */
const keepersToClose: LeaseKeeper[] = [];

/** What the keeper told its worker, as text only, so nothing recorded reaches a run's objects. */
type KeeperReports = {
    readonly events: LeaseKeeperEvents;
    readonly lines: string[];
};

function keeperReports(): KeeperReports
{
    const lines: string[] = [];

    return {
        lines: lines,
        events: {
            onLeaseLost: (jobId) =>
            {
                lines.push(`lease lost: ${jobId}`);
            },
            onRenewalFailed: (failure) =>
            {
                lines.push(`renewal failed: ${failure.reason}`);
            },
            onThreadLost: (reason) =>
            {
                lines.push(`thread lost: ${reason}`);
            },
            onThreadClosed: (closeFailure) =>
            {
                lines.push(`thread closed: ${closeFailure ?? "cleanly"}`);
            },
        },
    };
}

/**
 * Keeps one lease while work runs that renews it once on the thread,
 * then answers a value of its own, and hands back weak references to the
 * work, its promise, its answer and what it closed over, all made in this
 * frame so the caller's holds none of them.
 */
async function keepOneLease(keeper: LeaseKeeper, threads: InProcessLeaseThreads, run: number): Promise<readonly LabelledReference[]>
{
    const references: LabelledReference[] = [];
    const lease: JobLease = { jobId: Bun.randomUUIDv7(), workerId: WORKER_ID };
    const closedOver = { label: `run ${run}'s report`, rows: new Array(100).fill(run) };
    const answer = { summary: `run ${run}'s summary`, rowCount: closedOver.rows.length };

    const renewOnceThenAnswer = async (): Promise<object> =>
    {
        // The keeper's instruction to renew reaches the thread first.
        await InProcessLeaseThread.afterPendingReports();
        await threads.advance(RENEWAL_INTERVAL_MS);

        return closedOver.rows.length === answer.rowCount ? answer : {};
    };

    const work = (): Promise<object> =>
    {
        const workPromise = renewOnceThenAnswer();

        references.push(GarbageCollectionProbe.labelled(`run ${run}'s work promise`, workPromise));

        return workPromise;
    };

    references.push(
        GarbageCollectionProbe.labelled(`run ${run}'s work`, work),
        GarbageCollectionProbe.labelled(`run ${run}'s closed-over report`, closedOver),
        GarbageCollectionProbe.labelled(`run ${run}'s answer`, answer)
    );

    const answered = await keeper.keepWhile(lease, "WitnessedJob", ATTEMPT_DEADLINE, work);

    if (answered !== answer)
    {
        throw new Error(`run ${run}'s work did not answer through keepWhile()`);
    }

    // The keeper's instruction to stop reaches the thread.
    await InProcessLeaseThread.afterPendingReports();

    return references;
}

afterEach(() =>
{
    for (const keeper of keepersToClose.splice(0))
    {
        keeper.close();
    }
});

describe("what keepWhile() leaves behind", () =>
{
    test("once its work has settled, the keeper holds neither the work, its promise and answer, nor what it closed over", async () =>
    {
        const threads = new InProcessLeaseThreads();
        const reports = keeperReports();
        const keeper = new LeaseKeeper({
            connectionName: "jobs-primary",
            plan: InProcessLeaseThreads.planFor(WORKER_ID),
            leaseMs: LEASE_MS,
            renewOnMainThread: async () => "settled",
            startThread: threads.starter,
            events: reports.events,
        });
        const runs: (readonly LabelledReference[])[] = [];

        keepersToClose.push(keeper);
        await keeper.start();

        for (let run = 0; run < RUNS; run += 1)
        {
            runs.push(await keepOneLease(keeper, threads, run));
        }

        // Each lease was renewed once on the thread while its work ran, and nothing went wrong.
        expect(threads.renewer.renewals).toHaveLength(RUNS);
        expect(reports.lines).toEqual([]);
        expect(await GarbageCollectionProbe.earlierRunsObjectsStillHeld(runs, { withinMs: COLLECTION_WINDOW_MS })).toEqual([]);
        // Read after the probe, so every collection ran with the keeper and its thread held.
        expect(keeper.hasLostThread).toBe(false);
        expect(threads.latest().instructionsOf("stop")).toHaveLength(RUNS);
    }, LEAK_CASE_TIMEOUT_MS);
});
