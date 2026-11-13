import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import { JobKernel } from "@voltis/modules/Job/JobKernel";
import type { JobAttemptRequest } from "@voltis/modules/Job/Types/JobAttemptRequest";
import type { JobAttemptResult } from "@voltis/modules/Job/Types/JobAttemptResult";
import type { QueueConfigShape } from "@voltis/modules/Queue/Config/QueueConfig";
import { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { QueueSettings } from "@voltis/modules/Queue/QueueSettings";
import { GarbageCollectionProbe } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import type { LabelledReference } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import { ScannedFixtureTree } from "@voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { runInEndingTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { WitnessedJob } from "../fixtures/queue-live-app/modules/Probe/Application/Jobs/WitnessedJob";
import { AttemptWitness } from "../fixtures/queue-live-app/modules/Probe/Application/Services/AttemptWitness";
import type { WitnessedAttempt } from "../fixtures/queue-live-app/modules/Probe/Application/Services/AttemptWitness";

/**
 * A job on a sync connection runs inside the `queue()` call that queued
 * it, so a request that queues several jobs outlives every one of them.
 * While the request still runs, nothing it holds, and nothing the queue
 * or the job runtime holds for it, may keep a finished job's objects: its
 * instance, its attempt's store, its context and its payload. A leak here
 * grows with every job a request queues, and lasts as long as the request.
 *
 * The case queues several jobs inside one request and asks about every
 * job but the last, since the runtime may still hold what the most recent
 * work touched, while the request is still running. The fixture's
 * `WitnessedJob` hands its objects to the case from inside its attempt,
 * and a real job kernel that notes each attempt request it is given
 * hands over the request the sync driver built, with the payload as the
 * driver queued it, which the job never sees: it reads a decoded copy.
 */

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/queue-live-app", import.meta.url));

/**
 * How long the probe waits for the earlier runs' objects to go. In the
 * whole slow suite a JIT compilation has held the most recent work's
 * objects for thirteen seconds though nothing leaked, so the window is
 * more than twice that; a leak still fails, once the window closes.
 */
const COLLECTION_WINDOW_MS = 30_000;

/** Longer than the probe's window, so a leak fails on its assertion rather than the runner's timeout. */
const LEAK_CASE_TIMEOUT_MS = 40_000;

/** How many jobs the request queues. */
const RUNS = 5;

const SYNC_QUEUE_CONFIG: QueueConfigShape = {
    default: "sync",
    connections: {
        sync: { driver: "sync" },
    },
};

let fixtureTree: ScannedFixtureTree;
let restoreLogger: () => void = () => {};

/**
 * A real job kernel that notes, weakly, each attempt request it is given
 * and the payload the request carries, until the case takes them.
 */
class RequestNotingJobKernel extends JobKernel
{
    private notedReferences: LabelledReference[] = [];

    public override async runAttempt(request: JobAttemptRequest): Promise<JobAttemptResult>
    {
        this.notedReferences.push(
            GarbageCollectionProbe.labelled("attempt request", request),
            GarbageCollectionProbe.labelled("queued payload", request.payload as object)
        );

        return await super.runAttempt(request);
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
 * A queue manager over `container`, with `jobKernel` connected, as the
 * Queue module connects one at boot.
 */
function syncQueueOver(container: ServiceContainer, jobKernel: JobKernel): QueueManager
{
    const manager = new QueueManager(QueueSettings.fromConfig(SYNC_QUEUE_CONFIG, false, null), container, new FrameworkJobRegistry());

    manager.connectJobKernel(jobKernel);

    return manager;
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

beforeAll(async () =>
{
    fixtureTree = await ScannedFixtureTree.scan(FIXTURE_ROOT);
});

beforeEach(() =>
{
    restoreLogger = installCapturingLogger().restore;
});

afterEach(() =>
{
    AttemptWitness.reset();
    restoreLogger();
});

describe("what a sync job leaves behind in the request that queued it", () =>
{
    test("while the request still runs, it holds none of a finished job's instance, store, context, request or payload", async () =>
    {
        const container = fixtureTree.createContainer();
        // Built here, outside every async store, as a kernel is built at boot.
        const jobKernel = new RequestNotingJobKernel({
            serviceContainer: container,
            exceptionHandlers: [],
            frameworkJobs: new FrameworkJobRegistry(),
        });
        const manager = syncQueueOver(container, jobKernel);
        const runs: (readonly LabelledReference[])[] = [];

        AttemptWitness.whenHandled((attempt) =>
        {
            runs.push([...attemptObjectsOf(runs.length, attempt), ...jobKernel.takeNotedReferences(runs.length)]);
        });

        await runInEndingTestRequestScope(async (requestStore) =>
        {
            for (let run = 0; run < RUNS; run += 1)
            {
                await manager.push(WitnessedJob, { label: `report ${run}` });
            }

            expect(runs).toHaveLength(RUNS);
            expect(await GarbageCollectionProbe.earlierRunsObjectsStillHeld(runs, { withinMs: COLLECTION_WINDOW_MS })).toEqual([]);
            // Read after the probe, so every collection ran with the request still running.
            expect(requestStore.isDisposed).toBe(false);
            expect(RequestScope.requireFrame().requestScopedInstanceStore).toBe(requestStore);
        }, { outcome: "completed" }, { channel: RequestScopeChannel.HTTP });
    }, LEAK_CASE_TIMEOUT_MS);
});
