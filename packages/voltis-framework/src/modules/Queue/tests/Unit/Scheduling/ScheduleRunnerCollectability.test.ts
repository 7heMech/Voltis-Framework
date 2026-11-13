import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Clock } from "@voltis/modules/DateTime/Clock";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { resetBoundClock } from "@voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { ScheduleRunner } from "@voltis/modules/Queue/Scheduling/ScheduleRunner";
import type { ScheduleTimer } from "@voltis/modules/Queue/Scheduling/Types/ScheduleTimer";
import { GarbageCollectionProbe } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import type { LabelledReference } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import { installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { InMemoryQueueDriver } from "@voltis/modules/Testing/Internal/Queue/InMemoryQueueDriver";
import { TestScheduleEntries } from "@voltis/modules/Testing/Internal/Queue/TestScheduleEntries";

/**
 * A worker's `ScheduleRunner` arms its timers with the framework's own
 * stepped timer, whose callback holds the runner and an entry, and
 * through the runner every entry and the driver. A worker stops its
 * runner as it stops, and the process can run on after that: once
 * `stopAllTimers()` has run, no timer may still be armed, or the stopped
 * runner would stay in memory until its entries' next runs came due, a
 * day or a month away.
 *
 * The stopped case starts and stops a runner several times, with the
 * real stepped timer, and asks about every run but the last, since the
 * runtime may still hold what the most recent work touched. The contrast
 * case leaves the timers armed and finds every runner held, so the
 * stopped case cannot pass because no timer held a runner at all.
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

/** How many runners each case starts. */
const RUNS = 5;

/** Monday 2 November 2026, thirty seconds before 09:00 UTC, so every entry's next run is a real wait away. */
const STARTED_AT = "2026-11-02T08:59:30.000Z";

const WORKER_ID = "worker-a";

let restoreLogger: () => void = () => {};

/** How many timers the runners of a case armed, counted without holding anything a timer's callback reaches. */
class ArmedTimerCount
{
    public count: number = 0;

    /** The stepped timer a worker arms with, counted. */
    public readonly startTimer = (delayMs: number, onDue: () => void): ScheduleTimer =>
    {
        this.count += 1;

        return ScheduleRunner.startSteppedTimer(delayMs, onDue);
    };
}

/** Weak references to a started runner, its entries and its driver, and a way to stop it that does not hold it. */
type StartedRunner = {
    readonly references: readonly LabelledReference[];
    readonly stopAllTimers: () => void;
};

/**
 * Starts a runner over two entries, with a driver of its own, and hands
 * back weak references to the runner, its entries and its driver, so
 * nothing in the calling frame holds them.
 */
async function startedRunner(run: number, armedTimers: ArmedTimerCount): Promise<StartedRunner>
{
    const entries = [TestScheduleEntries.reportEntry(`run ${run} daily`, "0 9 * * *"), TestScheduleEntries.reportEntry(`run ${run} monthly`, "0 3 1 * *")];
    const driver = new InMemoryQueueDriver();
    const runner = new ScheduleRunner({ workerId: WORKER_ID, entries: entries, driver: driver, startTimer: armedTimers.startTimer });

    await runner.start();

    const runnerReference = new WeakRef(runner);

    return {
        references: [
            GarbageCollectionProbe.labelled(`run ${run}'s runner`, runner),
            GarbageCollectionProbe.labelled(`run ${run}'s entries`, entries),
            GarbageCollectionProbe.labelled(`run ${run}'s driver`, driver),
        ],
        // Reached through a weak reference, so stopping a runner later does
        // not hold it in the meantime.
        stopAllTimers: () =>
        {
            runnerReference.deref()?.stopAllTimers();
        },
    };
}

beforeEach(() =>
{
    restoreLogger = installCapturingLogger().restore;
    Clock.bind(new FrozenClock(Instant.fromIso(STARTED_AT)));
});

afterEach(() =>
{
    resetBoundClock();
    restoreLogger();
});

describe("what a stopped schedule runner leaves armed", () =>
{
    test("once stopAllTimers() has run, no timer holds the runner, its entries or its driver", async () =>
    {
        const armedTimers = new ArmedTimerCount();
        const runs: (readonly LabelledReference[])[] = [];

        for (let run = 0; run < RUNS; run += 1)
        {
            const started = await startedRunner(run, armedTimers);

            started.stopAllTimers();
            runs.push(started.references);
        }

        // Two entries, each armed once at the start.
        expect(armedTimers.count).toBe(RUNS * 2);
        expect(await GarbageCollectionProbe.earlierRunsObjectsStillHeld(runs, { withinMs: COLLECTION_WINDOW_MS })).toEqual([]);
    }, LEAK_CASE_TIMEOUT_MS);

    test("while its timers are armed, they hold the runner: the hold the stopped case proves is gone", async () =>
    {
        const armedTimers = new ArmedTimerCount();
        const startedRunners: StartedRunner[] = [];

        for (let run = 0; run < RUNS; run += 1)
        {
            startedRunners.push(await startedRunner(run, armedTimers));
        }

        try
        {
            const runs = startedRunners.map((started) => started.references);
            const everyEarlierObject = runs.slice(0, -1).flat().map((labelledReference) => labelledReference.label);

            // One attempt is enough: an armed timer never lets go on its own.
            expect(await GarbageCollectionProbe.earlierRunsObjectsStillHeld(runs, { withinMs: 0 })).toEqual(everyEarlierObject);
        }
        finally
        {
            for (const started of startedRunners)
            {
                started.stopAllTimers();
            }
        }
    });
});
