import { afterEach, describe, expect, test } from "bun:test";

import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { Duration } from "@voltis/modules/DateTime/Duration";
import type { QueueSelection } from "@voltis/modules/Queue/Types/QueueSelection";
import type { ReservationResult } from "@voltis/modules/Queue/Types/ReservationResult";
import { GarbageCollectionProbe } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import type { LabelledReference } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import { waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { InMemoryQueueDriver } from "@voltis/modules/Testing/Internal/Queue/InMemoryQueueDriver";
import { InProcessLeaseThreads } from "@voltis/modules/Testing/Internal/Queue/InProcessLeaseThreads";
import { InProcessQueueWorker } from "@voltis/modules/Testing/Internal/Queue/InProcessQueueWorker";
import { AttemptWitness } from "../../fixtures/queue-live-app/modules/Probe/Application/Services/AttemptWitness";
import type { WitnessedAttempt } from "../../fixtures/queue-live-app/modules/Probe/Application/Services/AttemptWitness";

/**
 * A queue worker runs attempt after attempt for its whole life, so once
 * an attempt has settled, nothing the worker keeps may hold its objects:
 * the job instance, the attempt's store and context, and the envelope
 * the worker reserved, with its payload. A leak here grows with every job
 * a worker runs, for as long as the process lives.
 *
 * The case runs several jobs, one after another, through a real worker
 * run in-process (`InProcessQueueWorker`), and asks about every job but
 * the last, since the runtime may still hold what the most recent work
 * touched, while the worker is still running. The fixture's
 * `WitnessedJob` hands its objects to the case from inside its attempt,
 * and the store notes each reservation it hands the worker. The store
 * keeps no finished job, so once a job has finished the store itself
 * holds none of its reservation, envelope or payload.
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

/** How many jobs the worker runs. */
const RUNS = 5;

/**
 * The memory store, keeping no finished job, which notes, weakly, each
 * reservation it hands out, with its envelope and payload, until the case
 * takes them.
 */
class ReservationNotingQueueStore extends InMemoryQueueDriver
{
    private notedReferences: LabelledReference[] = [];

    public constructor()
    {
        super({
            keepsFinishedJobs: false,
            leaseRenewalPlan: (workerId) => InProcessLeaseThreads.planFor(workerId),
        });
    }

    public override async reserve(selection: QueueSelection, workerId: string, lease: Duration): Promise<ReservationResult>
    {
        const reservation = await super.reserve(selection, workerId, lease);

        if (reservation.outcome === "reserved")
        {
            this.notedReferences.push(
                GarbageCollectionProbe.labelled("reservation", reservation.reservation),
                GarbageCollectionProbe.labelled("claimed envelope", reservation.reservation.envelope),
                GarbageCollectionProbe.labelled("claimed payload", reservation.reservation.envelope.payload as object)
            );
        }

        return reservation;
    }

    /** The references noted since the last call, each label prefixed with `run`'s name. */
    public takeNotedReferences(run: number): readonly LabelledReference[]
    {
        const notedReferences = this.notedReferences;

        this.notedReferences = [];

        return notedReferences.map((noted) => ({ label: `run ${run}'s ${noted.label}`, reference: noted.reference }));
    }
}

/**
 * Labelled weak references to run `run`'s job, context and payload, and
 * to the store of the frame the calling code runs in, which inside the
 * job's `handle()` is the attempt's own.
 */
function attemptObjectsOf(run: number, attempt: WitnessedAttempt): readonly LabelledReference[]
{
    const frame = RequestScope.currentFrame();

    if (frame === null || frame.channel !== RequestScopeChannel.JOB)
    {
        throw new Error(`run ${run}'s job ran outside a JOB frame of its own`);
    }

    return [
        GarbageCollectionProbe.labelled(`run ${run}'s job`, attempt.job),
        GarbageCollectionProbe.labelled(`run ${run}'s store`, frame.requestScopedInstanceStore),
        GarbageCollectionProbe.labelled(`run ${run}'s context`, attempt.context),
        GarbageCollectionProbe.labelled(`run ${run}'s payload`, attempt.payload as object),
    ];
}

afterEach(async () =>
{
    AttemptWitness.reset();
    await InProcessQueueWorker.removeAll();
});

describe("what a settled attempt leaves behind in its worker", () =>
{
    test("while the worker still runs, it holds none of a settled job's instance, store, context, reservation or payload", async () =>
    {
        const queueStore = new ReservationNotingQueueStore();
        const harness = await InProcessQueueWorker.create({ driver: queueStore, keepsFinishedJobs: false });
        const runs: (readonly LabelledReference[])[] = [];

        AttemptWitness.whenHandled((attempt) =>
        {
            runs.push([...attemptObjectsOf(runs.length, attempt), ...queueStore.takeNotedReferences(runs.length)]);
        });

        const workerEnding = harness.run();

        await harness.whenTakingJobs();

        for (let run = 0; run < RUNS; run += 1)
        {
            await harness.push("WitnessedJob", `run-${run}`, { label: `report ${run}` });
            await waitUntil(() => queueStore.callsOf("finish") === run + 1, `run ${run}'s job to finish`);
        }

        expect(runs).toHaveLength(RUNS);
        expect(queueStore.jobs()).toEqual([]);
        expect(await GarbageCollectionProbe.earlierRunsObjectsStillHeld(runs, { withinMs: COLLECTION_WINDOW_MS })).toEqual([]);

        // Stopped after the probe, so every collection ran with the worker still running.
        harness.worker.stop();

        expect(await workerEnding).toEqual({ reason: "stopped" });
    }, LEAK_CASE_TIMEOUT_MS);
});
