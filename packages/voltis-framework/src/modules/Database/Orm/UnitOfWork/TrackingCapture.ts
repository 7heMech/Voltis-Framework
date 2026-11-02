import { AsyncLocalStorage } from "node:async_hooks";

import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { TrackedObjectEntry } from "@voltis/modules/Database/Orm/Types/TrackedObjectEntry";
import type { IdentityMap } from "@voltis/modules/Database/Orm/UnitOfWork/IdentityMap";

/**
 * The storage box lives on `globalThis` so every bundle copy shares ONE
 * `AsyncLocalStorage` instance — a capture opened through one copy must
 * see the objects tracked through another. The full cross-bundle
 * rationale is documented once, on `GlobalServiceSlot`.
 */
const TRACKING_CAPTURE_STORAGE_KEY = Symbol.for("voltis.framework.TrackingCapture.storage");

type TrackingCaptureStorageBox = {
    readonly storage: AsyncLocalStorage<TrackingCapture>;
};

/** One object a unit of work started tracking, with the identity map that holds it. */
type CapturedEntry = {
    readonly identityMap: IdentityMap;
    readonly binding: PersistenceBinding;
    readonly normalisedKey: string;
    readonly entry: TrackedObjectEntry;
};

/**
 * Records the objects the unit of work starts tracking while some work
 * runs, so they can be let go of afterwards. `chunk()` uses it to keep
 * a long walk's memory flat: it captures each batch's rows, and the
 * rows their relations and parts load, then releases them before
 * reading the next batch, so the identity map holds one batch at a
 * time rather than the whole table. Work that throws has what it
 * captured released before its error propagates, so a batch that
 * fails to load is let go of as a finished one is.
 *
 * ```ts
 * // `read` is the walk's TrackedRead, begun before its first statement.
 * const { result: rows, capture } = await TrackingCapture.around(
 *     async () => await reader.hydrate(batch, read)
 * );
 *
 * yield rows;
 * capture.release(); // the identity map forgets this batch's rows
 * ```
 *
 * Only the work's own async calls are captured: not objects tracked by
 * other work running at the same time, nor an object the request was
 * already tracking before the work began.
 *
 * Not in `FrameworkGlobalsReset`, like `SavepointScopeContext`: its
 * `globalThis` box holds only the `AsyncLocalStorage`, which holds
 * nothing outside a run.
 */
export class TrackingCapture
{
    public static readonly displayName: string = "TrackingCapture";

    private readonly capturedEntries: CapturedEntry[] = [];

    /**
     * Runs `work`, capturing every object tracked while it runs. When
     * `work` throws, what it captured is released before its error
     * propagates, since the caller never receives the capture.
     */
    public static async around<ResultType>(work: () => Promise<ResultType>): Promise<{ readonly result: ResultType; readonly capture: TrackingCapture }>
    {
        const capture = new TrackingCapture();

        try
        {
            const result = await TrackingCapture.readStorage().run(capture, work);

            return { result: result, capture: capture };
        }
        catch (workFailure)
        {
            capture.release();

            throw workFailure;
        }
    }

    /**
     * Notes an object `identityMap` started tracking, for the capture the
     * calling code runs under, if any.
     */
    public static noteTracked(identityMap: IdentityMap, binding: PersistenceBinding, normalisedKey: string, entry: TrackedObjectEntry): void
    {
        TrackingCapture.readStorage().getStore()?.capturedEntries.push({
            identityMap: identityMap,
            binding: binding,
            normalisedKey: normalisedKey,
            entry: entry,
        });
    }

    /**
     * Stops the identity map tracking every object captured, so a later
     * read of one of their rows builds a new object. Their records stay,
     * so one already staged still commits, and the staged set holds it
     * until then; a commit that would write its row through the new
     * object too is refused.
     */
    public release(): void
    {
        // TODO(VOLT-608): investigate keeping the objects a release lets go
        // of in a weakly held index, so a row read again after the walk
        // hands back the object the app kept, and the request-end report
        // still sees it.
        for (const { identityMap, binding, normalisedKey, entry } of this.capturedEntries.splice(0))
        {
            identityMap.forgetEntry(binding, normalisedKey, entry);
        }
    }

    private static readStorage(): AsyncLocalStorage<TrackingCapture>
    {
        const globalRecord = globalThis as Record<PropertyKey, unknown>;
        const existingBox = globalRecord[TRACKING_CAPTURE_STORAGE_KEY] as TrackingCaptureStorageBox | undefined;

        if (existingBox !== undefined)
        {
            return existingBox.storage;
        }

        const freshBox: TrackingCaptureStorageBox = { storage: new AsyncLocalStorage<TrackingCapture>() };

        globalRecord[TRACKING_CAPTURE_STORAGE_KEY] = freshBox;

        return freshBox.storage;
    }
}
