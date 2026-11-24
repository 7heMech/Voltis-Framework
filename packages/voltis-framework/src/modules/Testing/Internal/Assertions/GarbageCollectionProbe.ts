/** How long a probe waits for its targets to be collected. */
type GarbageCollectionProbeOptions = {
    /**
     * The longest the probe waits, in milliseconds, a non-negative safe
     * integer: long enough for a compilation in progress to end. Ten
     * seconds unless given.
     */
    readonly withinMs?: number;
};

/** How often a probe repeats the work it asks about, and how long it waits. */
type RepeatedRunOptions = GarbageCollectionProbeOptions & {
    /** How many times the work runs, a safe integer of at least two. Five unless given. */
    readonly runs?: number;
};

/** A weak reference to one object some work let go of, named for a failure message: "run 2's store". */
export type LabelledReference = {
    readonly label: string;
    readonly reference: WeakRef<object>;
};

/**
 * Whether objects can be garbage-collected, for a test proving that
 * nothing keeps them once their owner has let them go. The test holds
 * each object only through a `WeakRef`, and the probe forces full
 * collections, each on a fresh turn of the event loop, until every
 * target is gone or the window has passed.
 *
 * The runtime itself keeps recently used objects alive for a while
 * after the code that used them has let them go, though nothing in the
 * application refers to them:
 * - Bun's collector scans the stack conservatively, so the pointers the
 *   most recent work left in stack slots and registers keep its objects
 *   alive until later work of the same shape writes over them. A
 *   request's objects can outlive it this way, while those of an
 *   earlier request, followed by others, are collected at once;
 * - the JIT compiles hot code on background threads, and a compilation
 *   keeps alive the values it has seen until the runtime installs it
 *   or drops it. Two things can delay that:
 *   - JSC pauses its compiler threads for every collection, so
 *     collections forced back to back can keep a compilation from
 *     ending: the probe waits longer and longer between them, from a
 *     few milliseconds to a quarter of a second;
 *   - JSC installs a finished compilation only when its function is
 *     next called, or when the main thread next asks for some function
 *     to be compiled. Code that is compiled already asks for nothing,
 *     and late in a long test run that is all the code a waiting probe
 *     runs. A compilation whose function the test never calls again
 *     would then keep its values until JSC drops the code it was made
 *     from for its age, which was measured at six seconds for a loop
 *     run once and at twelve in a run of the whole suite. So before
 *     each collection the probe runs a short loop in a function made
 *     for that attempt: it is new code, JSC is asked to compile it,
 *     and JSC installs every finished compilation as it takes the
 *     request.
 *
 * So a test proves something is collectable by repeating the work and
 * asking about every run but the last, through `earlierRunsStillHeld()`:
 * a leak holds every run's objects, and fails whatever the runtime
 * holds. What no collection can tell from the runtime's own holds is an
 * application keeping only its most recent work's objects.
 *
 * Each read of a `WeakRef` happens in a frame of its own, so it leaves
 * no pointer to a target behind in its caller.
 */
export class GarbageCollectionProbe
{
    public static readonly displayName: string = "GarbageCollectionProbe";

    private static readonly DEFAULT_WINDOW_MS: number = 10_000;
    private static readonly DEFAULT_RUNS: number = 5;
    private static readonly FIRST_INTERVAL_MS: number = 5;
    private static readonly LONGEST_INTERVAL_MS: number = 250;

    /**
     * How many times the loop of a function made for one attempt runs:
     * four times the five hundred turns after which JSC asks for a
     * loop's function to be compiled.
     */
    private static readonly COMPILATION_REQUEST_LOOP_TURNS: number = 2_000;

    /** How many functions the probe has made to ask for a compilation, which numbers the next one. */
    private static compilationRequestCount: number = 0;

    /**
     * Runs `runOnce` the given number of times, one run after another,
     * each handing back a weak reference to an object it let go of, and
     * gives the runs, counted from zero, whose object was still held when
     * the window closed — empty at the first attempt that finds them all
     * gone. The last run is never asked about, since the runtime may
     * still hold what the most recent work touched.
     */
    public static async earlierRunsStillHeld(
        runOnce: (run: number) => Promise<WeakRef<object>> | WeakRef<object>,
        options: RepeatedRunOptions = {}
    ): Promise<readonly number[]>
    {
        const runs = options.runs ?? GarbageCollectionProbe.DEFAULT_RUNS;

        if (Number.isSafeInteger(runs) === false || runs < 2)
        {
            throw new Error(`The probe repeats its work a safe integer of at least two times, not ${String(runs)}.`);
        }

        GarbageCollectionProbe.requireWindow(options);

        const references: WeakRef<object>[] = [];

        for (let run = 0; run < runs; run += 1)
        {
            references.push(await runOnce(run));
        }

        return await GarbageCollectionProbe.stillHeld(references.slice(0, -1), options);
    }

    /** A weak reference to `target`, named by `label` in a failure message. */
    public static labelled(label: string, target: object): LabelledReference
    {
        return { label: label, reference: new WeakRef(target) };
    }

    /**
     * For work whose runs each let go of several objects, which the
     * caller collected run by run: asks about every object of every run
     * but the last in one probe, and gives the labels of those still held
     * once the window has closed, empty at the first attempt that finds
     * them all gone. The last run is never asked about, as in
     * {@link earlierRunsStillHeld}, so there must be at least two runs.
     */
    public static async earlierRunsObjectsStillHeld(
        runs: readonly (readonly LabelledReference[])[],
        options: GarbageCollectionProbeOptions = {}
    ): Promise<readonly string[]>
    {
        if (runs.length < 2)
        {
            throw new Error(`The probe asks about every run but the last, so it needs at least two runs, not ${runs.length}.`);
        }

        const askedAbout = runs.slice(0, -1).flat();
        const heldPositions = await GarbageCollectionProbe.stillHeld(
            askedAbout.map((labelledReference) => labelledReference.reference),
            options
        );

        return heldPositions.map((position) => askedAbout[position]?.label ?? `position ${position}`);
    }

    /**
     * The positions in `references` whose targets are still held once
     * the window has closed: empty at the first attempt that finds
     * every target gone. Each attempt has the runtime install the
     * compilations it has finished, then forces a full collection. One
     * attempt is always made, so a window of zero asks once.
     */
    public static async stillHeld(references: readonly WeakRef<object>[], options: GarbageCollectionProbeOptions = {}): Promise<readonly number[]>
    {
        const windowMs = GarbageCollectionProbe.requireWindow(options);
        const deadline = performance.now() + windowMs;
        let intervalMs = GarbageCollectionProbe.FIRST_INTERVAL_MS;
        let heldPositions: readonly number[];

        do
        {
            await GarbageCollectionProbe.nextTurn(intervalMs);
            GarbageCollectionProbe.installFinishedCompilations();
            Bun.gc(true);

            heldPositions = GarbageCollectionProbe.heldPositionsOf(references);

            if (heldPositions.length === 0)
            {
                return heldPositions;
            }

            intervalMs = Math.min(intervalMs * 2, GarbageCollectionProbe.LONGEST_INTERVAL_MS);
        }
        while (performance.now() < deadline);

        return heldPositions;
    }

    /**
     * Has JSC install every compilation its background threads have
     * finished, so none goes on holding the values it captured: runs a
     * short loop in a function made for this call, which JSC asks to
     * have compiled, installing the finished ones as it does. The
     * number in the source makes each call's function new source, so it
     * is never code JSC has run, or compiled, before.
     */
    private static installFinishedCompilations(): void
    {
        GarbageCollectionProbe.compilationRequestCount += 1;

        const runNewCode = new Function(
            `let total = ${GarbageCollectionProbe.compilationRequestCount}; ` +
            `for (let turn = 0; turn < ${GarbageCollectionProbe.COMPILATION_REQUEST_LOOP_TURNS}; turn += 1) { total += turn; } ` +
            "return total;"
        );

        runNewCode();
    }

    private static requireWindow(options: GarbageCollectionProbeOptions): number
    {
        const windowMs = options.withinMs ?? GarbageCollectionProbe.DEFAULT_WINDOW_MS;

        if (Number.isSafeInteger(windowMs) === false || windowMs < 0)
        {
            throw new Error(`The probe's window is a non-negative safe integer of milliseconds, not ${String(windowMs)}.`);
        }

        return windowMs;
    }

    /** Read in a frame of its own, which is gone once it returns, with whatever pointers the reads left. */
    private static heldPositionsOf(references: readonly WeakRef<object>[]): readonly number[]
    {
        return references.flatMap((reference, position) => reference.deref() === undefined ? [] : [position]);
    }

    private static nextTurn(milliseconds: number): Promise<void>
    {
        return new Promise((resolve) => setTimeout(resolve, milliseconds));
    }
}
