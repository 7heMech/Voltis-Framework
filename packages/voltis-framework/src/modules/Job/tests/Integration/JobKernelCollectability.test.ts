import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import type { JobExceptionHandlerMapping } from "@voltis/modules/Job/ExceptionHandling/JobExceptionHandlerMapping";
import { GarbageCollectionProbe } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import { ScannedFixtureTree } from "@voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { JobKernelHarness } from "@voltis/modules/Testing/Internal/Job/JobKernelHarness";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { ReportFailure } from "../fixtures/queued-work-app/modules/Reports/Application/Exceptions/ReportFailure";
import { MappedJobExceptionHandler } from "../fixtures/queued-work-app/modules/Reports/Application/Jobs/Exceptions/MappedJobExceptionHandler";
import { AttemptLedger } from "../fixtures/queued-work-app/modules/Reports/Application/Services/AttemptLedger";
import { FixtureBehaviour } from "../fixtures/queued-work-app/modules/Reports/Application/Services/FixtureBehaviour";

/**
 * A worker runs one kernel for its whole life, attempt after attempt, so
 * nothing the kernel or its container keeps may hold on to an attempt
 * once it has ended: its job instance, its scope's store and its
 * context, with everything they reach, the payload among it. A leak here
 * grows with every job a worker runs.
 *
 * Each case repeats the attempt and asks about every run but the last,
 * as `GarbageCollectionProbe.earlierRunsStillHeld()` does, since the
 * runtime may still hold what the most recent work touched; a leak holds
 * every run's objects. It asks about every object of those runs in one
 * probe: a probe for each kind of object, each repeating the attempts,
 * found the earlier runs' objects held for seconds longer when the whole
 * directory ran, though every one was collected in the end. The kernel
 * and its container are held to the end of each case, so an attempt's
 * objects can go only if they let go of them.
 */

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/queued-work-app", import.meta.url));

/**
 * How long each case's probe waits for the earlier runs' objects to go.
 * The suites before this one have already run attempts, so one of the
 * runs asked about can be the one that starts a JIT compilation of the
 * kernel's code, and a compilation holds that run's objects until the
 * compiler threads reach it. In the whole slow suite, behind the
 * compilations the earlier suites had queued, that took thirteen
 * seconds in every failure seen, past the probe's own ten-second
 * window, though nothing leaked. Thirty seconds is more than twice
 * that; a leak still fails, once the window closes.
 */
const COLLECTION_WINDOW_MS = 30_000;

/** Longer than the probe's window, so a leak fails on its assertion rather than the runner's timeout. */
const LEAK_CASE_TIMEOUT_MS = 40_000;

const REPORT_FAILURE_MAPPING: JobExceptionHandlerMapping = {
    exceptions: [ReportFailure],
    handler: MappedJobExceptionHandler,
};

/** A weak reference to one object an attempt made, named for a failure message: "run 2's store". */
type LabelledReference = {
    readonly label: string;
    readonly reference: WeakRef<object>;
};

/** How many times each case runs the attempt. */
const RUNS = 5;

let fixtureTree: ScannedFixtureTree;
let restoreLogger: () => void = () => {};

/**
 * The objects of every run but the last still held once the probe's
 * window has closed, by label: empty when every one was collected. Each
 * object of a run is asked about at once, so one probe covers them all.
 */
async function stillHeldAfterEveryRunButTheLast(runs: readonly (readonly LabelledReference[])[]): Promise<readonly string[]>
{
    const askedAbout = runs.slice(0, -1).flat();
    const heldPositions = await GarbageCollectionProbe.stillHeld(askedAbout.map((labelled) => labelled.reference), {
        withinMs: COLLECTION_WINDOW_MS,
    });

    return heldPositions.map((position) => askedAbout[position]?.label ?? `position ${position}`);
}

/**
 * Labelled weak references to run `run`'s job and context, and to the
 * store of the frame the calling code runs in, which inside `handle()`
 * is the attempt's own.
 */
function attemptObjectsOf(run: number, job: object, context: object): readonly LabelledReference[]
{
    const store = RequestScope.currentFrame()?.requestScopedInstanceStore;

    if (store === undefined)
    {
        throw new Error("the job ran outside any frame");
    }

    return [
        { label: `run ${run}'s job`, reference: new WeakRef(job) },
        { label: `run ${run}'s store`, reference: new WeakRef(store) },
        { label: `run ${run}'s context`, reference: new WeakRef(context) },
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
    FixtureBehaviour.reset();
    restoreLogger();
});

describe("what an ended attempt leaves behind", () =>
{
    test("a finished attempt's job, store and context can be collected once it has ended", async () =>
    {
        const container = fixtureTree.createContainer();
        const kernel = JobKernelHarness.kernelOver(container);
        const runs: (readonly LabelledReference[])[] = [];

        container.requestScoped(AttemptLedger, AttemptLedger);
        FixtureBehaviour.whenHandled((call) =>
        {
            runs.push(attemptObjectsOf(runs.length, call.job, call.context));
        });

        for (let run = 0; run < RUNS; run += 1)
        {
            const result = await kernel.runAttempt(JobKernelHarness.attemptAt(fixtureTree.classKeyOf("ProbeJob"), {
                payload: { label: `report ${run}` },
            }));

            expect(result.outcome).toBe("finished");
        }

        expect(runs).toHaveLength(RUNS);
        expect(await stillHeldAfterEveryRunButTheLast(runs)).toEqual([]);
        // Read after the probe, so every collection ran with the kernel and its container held.
        expect(container.isDisposed).toBe(false);
        expect((await kernel.runAttempt(JobKernelHarness.attemptAt(fixtureTree.classKeyOf("ProbeJob")))).outcome).toBe("finished");
    }, LEAK_CASE_TIMEOUT_MS);

    test("a failed attempt's job, store and context, which its exception handlers were handed, and its failed() hook's instance, can be collected too", async () =>
    {
        const container = fixtureTree.createContainer();
        const kernel = JobKernelHarness.kernelOver(container, { exceptionHandlers: [REPORT_FAILURE_MAPPING] });
        const runs: LabelledReference[][] = [];

        FixtureBehaviour.whenHandled((call) =>
        {
            runs.push([...attemptObjectsOf(runs.length, call.job, call.context)]);

            throw new ReportFailure("the ledger was unreachable");
        });
        FixtureBehaviour.mappedHandlerBehaves({ render: () => null });
        FixtureBehaviour.whenFailedHookRuns((call) =>
        {
            runs.at(-1)?.push({ label: `run ${runs.length - 1}'s failed() hook job`, reference: new WeakRef(call.job) });
        });

        for (let run = 0; run < RUNS; run += 1)
        {
            const request = JobKernelHarness.attemptAt(fixtureTree.classKeyOf("ProbeJob"), {
                attempt: 3,
                maxAttempts: 3,
                payload: { label: `report ${run}` },
            });
            const result = JobKernelHarness.requireOutcome(await kernel.runAttempt(request), "failed");

            await kernel.runFailedHook(request, result.error);
        }

        expect(runs.map((objects) => objects.length)).toEqual([4, 4, 4, 4, 4]);
        expect(await stillHeldAfterEveryRunButTheLast(runs)).toEqual([]);
        expect(container.isDisposed).toBe(false);
    }, LEAK_CASE_TIMEOUT_MS);
});
