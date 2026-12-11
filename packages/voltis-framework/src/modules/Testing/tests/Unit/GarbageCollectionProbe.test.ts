import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { GarbageCollectionProbe } from "#voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import { slowTestsEnabled } from "#voltis/modules/Testing/Internal/SlowTestGate";

/**
 * The probe tells an object nothing holds from one something does: the
 * first it finds gone, stopping at the first attempt that does; the
 * second it names as still held, once its window has closed with a
 * collection forced on every attempt. An object held only for a while,
 * as the runtime holds a recently used one, is found gone once the hold
 * ends; and work repeated through `earlierRunsStillHeld()` is asked
 * about in every run but the last, whose objects the runtime may still
 * hold. An object only a finished compilation holds is found gone at
 * once, since the probe has the runtime install such compilations
 * before each collection.
 */

const slowTest = test.skipIf(slowTestsEnabled() === false);

/** An object only the returned `WeakRef` reaches, built in a frame that is gone once it returns. */
function unreferencedTarget(): WeakRef<object>
{
    return new WeakRef({ payload: new Array(1_000).fill("unreferenced") });
}

/** What the loop of {@link objectSeenByAnUninstalledCompilation} reads from its object on every turn. */
function payloadLengthOf(subject: { readonly payload: readonly string[] }): number
{
    return subject.payload.length;
}

/**
 * Runs a loop once over a new object, in a function made for this call
 * and never called again, and gives a weak reference to the object.
 * The loop runs long enough for JSC to start compiling the function
 * and ends before that compilation is installed, which leaves the
 * compilation holding the object: for six seconds, measured on macOS
 * and on Linux, when nothing has JSC install it.
 */
function objectSeenByAnUninstalledCompilation(): WeakRef<object>
{
    const subject = { payload: new Array<string>(1_000).fill("seen by a compilation") };
    const runLoopOnce = new Function(
        "read",
        "subject",
        "let total = 0; for (let turn = 0; turn < 1200; turn += 1) { total += read(subject); } return total;"
    );

    runLoopOnce(payloadLengthOf, subject);

    return new WeakRef(subject);
}

const restorableSpies: { mockRestore(): void }[] = [];

/** Counts the full collections forced for the rest of the case, while still forcing them. */
function countForcedCollections(): { readonly calls: () => number; readonly callOrder: () => readonly number[] }
{
    const collectionSpy = spyOn(Bun, "gc");

    restorableSpies.push(collectionSpy);

    return {
        calls: () => collectionSpy.mock.calls.filter((callArguments) => callArguments[0] === true).length,
        callOrder: () => collectionSpy.mock.invocationCallOrder,
    };
}

/** Records the source of every function made from text for the rest of the case, while still making them. */
function recordFunctionsMadeFromText(): { readonly sources: () => readonly string[]; readonly callOrder: () => readonly number[] }
{
    const functionSpy = spyOn(globalThis, "Function");

    restorableSpies.push(functionSpy);

    return {
        sources: () => functionSpy.mock.calls.map((callArguments) => String(callArguments.at(-1))),
        callOrder: () => functionSpy.mock.invocationCallOrder,
    };
}

/** The waits the probe makes before its attempts, in order: doubling from five milliseconds to a quarter of a second, then a quarter of a second each. */
const WAIT_SCHEDULE_MS: readonly number[] = [5, 10, 20, 40, 80, 160, ...new Array<number>(40).fill(250)];

/**
 * Records the wait before each of the probe's attempts for the rest of
 * the case, while still waiting: the probe's own, so a timer set
 * elsewhere in the process is never counted.
 */
function recordProbeWaits(): { readonly waits: () => readonly number[] }
{
    const probeInternals = GarbageCollectionProbe as unknown as { nextTurn(milliseconds: number): Promise<void> };
    const waitSpy = spyOn(probeInternals, "nextTurn");

    restorableSpies.push(waitSpy);

    return { waits: () => waitSpy.mock.calls.map((callArguments) => callArguments[0]) };
}

afterEach(() =>
{
    for (const restorableSpy of restorableSpies.splice(0))
    {
        restorableSpy.mockRestore();
    }
});

describe("GarbageCollectionProbe.stillHeld()", () => {
    test("finds an object nothing holds gone, long before its window closes", async () => {
        const forcedCollections = countForcedCollections();

        expect(await GarbageCollectionProbe.stillHeld([unreferencedTarget()])).toEqual([]);
        expect(forcedCollections.calls()).toBeLessThan(20);
    }, 15_000);

    test("names an object still held once its window has closed, a collection forced on every attempt", async () => {
        const heldTarget = { payload: new Array(1_000).fill("held") };
        const forcedCollections = countForcedCollections();
        const startedAt = performance.now();

        expect(await GarbageCollectionProbe.stillHeld([new WeakRef(heldTarget)], { withinMs: 300 })).toEqual([0]);
        expect(performance.now() - startedAt).toBeGreaterThanOrEqual(300);
        expect(forcedCollections.calls()).toBeGreaterThanOrEqual(2);

        // Held to the end, so every attempt above found it still there.
        expect(heldTarget.payload).toHaveLength(1_000);
    });

    test("names, by position, only the targets something still holds", async () => {
        const heldTarget = { payload: new Array(1_000).fill("held") };

        expect(await GarbageCollectionProbe.stillHeld([unreferencedTarget(), new WeakRef(heldTarget), unreferencedTarget()], { withinMs: 300 }))
            .toEqual([1]);
        expect(heldTarget.payload).toHaveLength(1_000);
    });

    test("finds an object gone once a hold that lasts a while ends, before its window closes", async () => {
        const holder: { target: object | null } = { target: { payload: new Array(1_000).fill("held for a while") } };
        const reference = new WeakRef(holder.target!);

        setTimeout(() =>
        {
            holder.target = null;
        }, 150);

        expect(await GarbageCollectionProbe.stillHeld([reference], { withinMs: 5_000 })).toEqual([]);
        expect(holder.target).toBeNull();
    });

    // How many attempts fit in a window depends on how long each forced
    // collection takes, which grows with the heap; the schedule does not.
    test("waits longer and longer between attempts, doubling from five milliseconds", async () => {
        const heldTarget = { payload: new Array(1_000).fill("held") };
        const probe = recordProbeWaits();

        expect(await GarbageCollectionProbe.stillHeld([new WeakRef(heldTarget)], { withinMs: 300 })).toEqual([0]);
        expect(probe.waits().length).toBeGreaterThanOrEqual(3);
        expect(probe.waits()).toEqual(WAIT_SCHEDULE_MS.slice(0, probe.waits().length));
        expect(heldTarget.payload).toHaveLength(1_000);
    });

    slowTest("stops doubling at a quarter of a second, however long its window", async () => {
        const heldTarget = { payload: new Array(1_000).fill("held") };
        const probe = recordProbeWaits();

        expect(await GarbageCollectionProbe.stillHeld([new WeakRef(heldTarget)], { withinMs: 2_500 })).toEqual([0]);
        expect(probe.waits().length).toBeGreaterThanOrEqual(8);
        expect(probe.waits()).toEqual(WAIT_SCHEDULE_MS.slice(0, probe.waits().length));
        expect(heldTarget.payload).toHaveLength(1_000);
    });

    test("asks once when its window is zero", async () => {
        const heldTarget = { payload: new Array(1_000).fill("held") };
        const forcedCollections = countForcedCollections();

        expect(await GarbageCollectionProbe.stillHeld([new WeakRef(heldTarget)], { withinMs: 0 })).toEqual([0]);
        expect(forcedCollections.calls()).toBe(1);
        expect(heldTarget.payload).toHaveLength(1_000);
    });

    test("finds an object gone once the last thing holding it lets it go", async () => {
        const holder: { target: object | null } = { target: { payload: new Array(1_000).fill("released") } };
        const reference = new WeakRef(holder.target!);

        expect(await GarbageCollectionProbe.stillHeld([reference], { withinMs: 20 })).toEqual([0]);

        holder.target = null;

        expect(await GarbageCollectionProbe.stillHeld([reference])).toEqual([]);
    }, 15_000);

    test("before each collection, runs a loop in a function of new source, made for that attempt", async () => {
        const heldTarget = { payload: new Array(1_000).fill("held") };
        const functionsMade = recordFunctionsMadeFromText();
        const forcedCollections = countForcedCollections();

        expect(await GarbageCollectionProbe.stillHeld([new WeakRef(heldTarget)], { withinMs: 100 })).toEqual([0]);

        const sources = functionsMade.sources();

        expect(forcedCollections.calls()).toBeGreaterThanOrEqual(2);
        expect(sources).toHaveLength(forcedCollections.calls());
        expect(new Set(sources).size).toBe(sources.length);

        for (const source of sources)
        {
            expect(source).toMatch(/for \(let turn = 0; turn < 2000; turn \+= 1\)/u);
        }

        // Each function is made, and run, before the collection of its attempt.
        const collectionOrder = forcedCollections.callOrder();

        for (const [attempt, madeAt] of functionsMade.callOrder().entries())
        {
            expect(madeAt).toBeLessThan(collectionOrder[attempt] ?? -1);
        }

        expect(heldTarget.payload).toHaveLength(1_000);
    });

    // Without the probe's request for a new compilation before each
    // collection, these objects stay held for about six seconds, past
    // the window here, whenever the probe's own code is compiled
    // already, as it is late in a run of the whole suite.
    test("finds objects only a finished compilation holds gone at once, though its function is never called again", async () => {
        const startedAt = performance.now();
        const references = [0, 1, 2, 3].map(() => objectSeenByAnUninstalledCompilation());

        // One more run, whose object the runtime may hold as its most recent work's.
        objectSeenByAnUninstalledCompilation();

        expect(await GarbageCollectionProbe.stillHeld(references, { withinMs: 3_000 })).toEqual([]);
        expect(performance.now() - startedAt).toBeLessThan(1_000);
    }, 15_000);

    test.each([
        ["a negative window", -1],
        ["a fraction", 1.5],
        ["NaN", Number.NaN],
        ["an infinite window", Number.POSITIVE_INFINITY],
        ["a window past the safe integers", 2 ** 53],
    ])("refuses %s, naming the value, before forcing any collection", async (_label, withinMs) => {
        const forcedCollections = countForcedCollections();
        const refusal = await FailureCapture.rejection(() => GarbageCollectionProbe.stillHeld([unreferencedTarget()], { withinMs }), Error);

        expect(refusal.message).toBe(`The probe's window is a non-negative safe integer of milliseconds, not ${String(withinMs)}.`);
        expect(forcedCollections.calls()).toBe(0);
    });
});

describe("GarbageCollectionProbe.earlierRunsStillHeld()", () => {
    test("runs the work the given number of times, one run after another, and asks about every run but the last", async () => {
        const runSteps: string[] = [];
        const latest: { target: object | null } = { target: null };

        // Every run takes the same path, each replacing the run before it
        // as the one target the case holds, so only the last run's target
        // is held at the end: asked about, it would be named.
        const stillHeld = await GarbageCollectionProbe.earlierRunsStillHeld(async (run) =>
        {
            runSteps.push(`run ${run} starts`);
            await new Promise((resolve) => setTimeout(resolve, 1));
            runSteps.push(`run ${run} ends`);
            latest.target = { payload: new Array(1_000).fill(`run ${run}`) };

            return new WeakRef(latest.target);
        }, { runs: 4 });

        expect(stillHeld).toEqual([]);
        expect(runSteps).toEqual([
            "run 0 starts", "run 0 ends", "run 1 starts", "run 1 ends",
            "run 2 starts", "run 2 ends", "run 3 starts", "run 3 ends",
        ]);
        expect(latest.target).toEqual({ payload: new Array(1_000).fill("run 3") });
    }, 15_000);

    test("names the earlier runs whose objects something still holds", async () => {
        const keptRuns: ReadonlySet<number> = new Set([1, 3]);
        const keptByTheWork: object[] = [];

        const stillHeld = await GarbageCollectionProbe.earlierRunsStillHeld((run) =>
        {
            const target = { payload: new Array(1_000).fill(`run ${run}`) };

            if (keptRuns.has(run))
            {
                keptByTheWork.push(target);
            }

            return new WeakRef(target);
        }, { runs: 5, withinMs: 300 });

        expect(stillHeld).toEqual([1, 3]);
        expect(keptByTheWork).toHaveLength(2);
    });

    test("runs five times unless told otherwise", async () => {
        let runCount = 0;

        await GarbageCollectionProbe.earlierRunsStillHeld(() =>
        {
            runCount += 1;

            return unreferencedTarget();
        });

        expect(runCount).toBe(5);
    }, 15_000);

    test.each([
        ["one run", 1],
        ["no runs", 0],
        ["a negative count", -1],
        ["a fraction", 2.5],
        ["NaN", Number.NaN],
        ["an infinite count", Number.POSITIVE_INFINITY],
    ])("refuses %s, naming it, before running the work", async (_label, runs) => {
        let ranTheWork = false;
        const refusal = await FailureCapture.rejection(() => GarbageCollectionProbe.earlierRunsStillHeld(() =>
        {
            ranTheWork = true;

            return unreferencedTarget();
        }, { runs }), Error);

        expect(refusal.message).toBe(`The probe repeats its work a safe integer of at least two times, not ${String(runs)}.`);
        expect(ranTheWork).toBe(false);
    });

    test("refuses a window that is no non-negative safe integer before running the work", async () => {
        let ranTheWork = false;
        const refusal = await FailureCapture.rejection(() => GarbageCollectionProbe.earlierRunsStillHeld(() =>
        {
            ranTheWork = true;

            return unreferencedTarget();
        }, { withinMs: -1 }), Error);

        expect(refusal.message).toBe("The probe's window is a non-negative safe integer of milliseconds, not -1.");
        expect(ranTheWork).toBe(false);
    });
});

describe("GarbageCollectionProbe.earlierRunsObjectsStillHeld()", () => {
    test("names, by label, only the objects of earlier runs something still holds, never the last run's", async () => {
        const keptByTheWork: object[] = [];
        const runs = [0, 1, 2].map((run) =>
        {
            const store = { payload: new Array(1_000).fill(`run ${run}'s store`) };
            const context = { payload: new Array(1_000).fill(`run ${run}'s context`) };

            // Run 1's store is kept, and so is every object of the last
            // run, which is never asked about, so only run 1's store is named.
            if (run === 1)
            {
                keptByTheWork.push(store);
            }

            if (run === 2)
            {
                keptByTheWork.push(store, context);
            }

            return [
                GarbageCollectionProbe.labelled(`run ${run}'s store`, store),
                GarbageCollectionProbe.labelled(`run ${run}'s context`, context),
            ];
        });

        expect(await GarbageCollectionProbe.earlierRunsObjectsStillHeld(runs, { withinMs: 300 })).toEqual(["run 1's store"]);
        expect(keptByTheWork).toHaveLength(3);
    });

    test("finds every earlier run's objects gone when nothing holds them", async () => {
        const runs = [0, 1, 2].map((run) => [GarbageCollectionProbe.labelled(`run ${run}'s job`, { payload: new Array(1_000).fill(run) })]);

        expect(await GarbageCollectionProbe.earlierRunsObjectsStillHeld(runs)).toEqual([]);
    }, 15_000);

    test.each([
        ["no runs", 0],
        ["one run", 1],
    ])("refuses %s, naming the count, before forcing any collection", async (_label, runCount) => {
        const forcedCollections = countForcedCollections();
        const runs = Array.from({ length: runCount }, (_, run) => [GarbageCollectionProbe.labelled(`run ${run}'s job`, {})]);
        const refusal = await FailureCapture.rejection(() => GarbageCollectionProbe.earlierRunsObjectsStillHeld(runs), Error);

        expect(refusal.message).toBe(`The probe asks about every run but the last, so it needs at least two runs, not ${runCount}.`);
        expect(forcedCollections.calls()).toBe(0);
    });
});
