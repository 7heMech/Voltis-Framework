import { describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { IdentityMap } from "@voltis/modules/Database/Orm/UnitOfWork/IdentityMap";
import { PersistenceRegistry } from "@voltis/modules/Database/Orm/UnitOfWork/PersistenceRegistry";
import { ScopeEndReporter } from "@voltis/modules/Database/Orm/UnitOfWork/ScopeEndReporter";
import { TrackingCapture } from "@voltis/modules/Database/Orm/UnitOfWork/TrackingCapture";
import { UnitOfWorkSettings } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { TrackedObjectEntry } from "@voltis/modules/Database/Orm/Types/TrackedObjectEntry";

/**
 * How `chunk()` lets go of a batch: `around()` captures every object
 * the identity map starts tracking while its work runs — its own work's
 * alone, never another capture's or an object tracked before — and
 * hands the capture back with the work's result, for `release()` to
 * drop from the identity map; when the work throws, it releases what
 * the work captured itself before the work's own failure propagates,
 * since its caller never receives the capture.
 */

const notes = table("notes", { id: serial().primaryKey(), body: text() });

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;

    public trackingBinding(): PersistenceBinding
    {
        return this.binding;
    }
}

const noteRows = new NoteRepository().trackingBinding();
const settings = UnitOfWorkSettings.fromConfig(undefined, undefined, false);
const owningStore = new RequestScopedInstanceStore();
const owningState = UnitOfWorkState.forStore(owningStore, owningStore, new PersistenceRegistry(), new ScopeEndReporter(settings), settings);

/** An entry tracking a fresh object, recorded under `normalisedKey`; neither the identity map nor the capture reads the record. */
function entryFor(normalisedKey: string): TrackedObjectEntry
{
    return {
        trackedObject: { trackedUnder: normalisedKey },
        record: {
            owner: owningState,
            binding: noteRows,
            key: { cells: { id: normalisedKey }, heldCells: { id: normalisedKey }, normalised: normalisedKey },
            snapshot: {},
            ownedChildren: new Map(),
            isRetired: false,
        },
    };
}

/**
 * Tracks a fresh object under `normalisedKey` unless the identity map
 * holds one, noting a new one for the capture the calling code runs
 * under, as the unit of work tracks a loaded row.
 */
function trackNote(identityMap: IdentityMap, normalisedKey: string): object
{
    return identityMap.objectFor(noteRows, normalisedKey, () =>
    {
        const entry = entryFor(normalisedKey);

        TrackingCapture.noteTracked(identityMap, noteRows, normalisedKey, entry);

        return entry;
    });
}

/** The keys, of those named, the identity map still holds. */
function heldKeys(identityMap: IdentityMap, normalisedKeys: readonly string[]): readonly string[]
{
    return normalisedKeys.filter((normalisedKey) => identityMap.findEntry(noteRows, normalisedKey) !== null);
}

describe("TrackingCapture", () => {
    describe("around(), when its work completes", () => {
        test("hands back the work's result with a capture of what it tracked, which stays tracked until release() lets the identity map go of it", async () => {
            const identityMap = new IdentityMap();

            const { result, capture } = await TrackingCapture.around(async () =>
            {
                trackNote(identityMap, "1");
                await Promise.resolve();
                trackNote(identityMap, "2");

                return "loaded";
            });

            expect(result).toBe("loaded");
            expect(heldKeys(identityMap, ["1", "2"])).toEqual(["1", "2"]);

            capture.release();

            expect(heldKeys(identityMap, ["1", "2"])).toEqual([]);
            expect(identityMap.size).toBe(0);
        });

        test("captures no object tracked before the work began, though the work reaches it again, so release() keeps it and lets go of the rest", async () => {
            const identityMap = new IdentityMap();
            const heldBefore = trackNote(identityMap, "1");

            const { capture } = await TrackingCapture.around(async () =>
            {
                expect(trackNote(identityMap, "1")).toBe(heldBefore);
                trackNote(identityMap, "2");
            });

            capture.release();

            expect(heldKeys(identityMap, ["1", "2"])).toEqual(["1"]);
        });

        test("an object tracked outside every capture is noted by none of them", async () => {
            const identityMap = new IdentityMap();

            trackNote(identityMap, "1");

            const { capture } = await TrackingCapture.around(async () => await Promise.resolve());

            capture.release();

            expect(heldKeys(identityMap, ["1"])).toEqual(["1"]);
        });
    });

    describe("around(), when its work throws", () => {
        test("lets go of what the work tracked before it rejected, then rejects with the work's own failure", async () => {
            const identityMap = new IdentityMap();
            const loadFailure = new Error("the batch's relation could not load");

            const failure = await FailureCapture.rejection(async () => await TrackingCapture.around(async () =>
            {
                trackNote(identityMap, "1");
                await Promise.resolve();
                trackNote(identityMap, "2");

                throw loadFailure;
            }));

            expect(failure).toBe(loadFailure);
            expect(heldKeys(identityMap, ["1", "2"])).toEqual([]);
            expect(identityMap.size).toBe(0);
        });

        test("lets go of what the work tracked when it throws before its first await, and rejects with that failure", async () => {
            const identityMap = new IdentityMap();
            const buildFailure = new Error("a stored row was refused");

            const failure = await FailureCapture.rejection(async () => await TrackingCapture.around((): Promise<never> =>
            {
                trackNote(identityMap, "1");

                throw buildFailure;
            }));

            expect(failure).toBe(buildFailure);
            expect(heldKeys(identityMap, ["1"])).toEqual([]);
        });

        test("a work that throws before it tracks anything rejects with its own failure, and the identity map keeps what it held", async () => {
            const identityMap = new IdentityMap();
            const refusal = new Error("the batch's first row was refused");

            trackNote(identityMap, "1");

            const failure = await FailureCapture.rejection(async () => await TrackingCapture.around(async () =>
            {
                await Promise.resolve();

                throw refusal;
            }));

            expect(failure).toBe(refusal);
            expect(heldKeys(identityMap, ["1"])).toEqual(["1"]);
            expect(identityMap.size).toBe(1);
        });

        test("keeps an object tracked before the work began, though the work reached it again before it threw", async () => {
            const identityMap = new IdentityMap();
            const heldBefore = trackNote(identityMap, "1");

            await FailureCapture.rejection(async () => await TrackingCapture.around(async () =>
            {
                trackNote(identityMap, "1");
                trackNote(identityMap, "2");

                throw new Error("the batch could not load");
            }));

            expect(heldKeys(identityMap, ["1", "2"])).toEqual(["1"]);
            expect(identityMap.findEntry(noteRows, "1")?.trackedObject).toBe(heldBefore);
        });

        test("a work that throws while another capture's work runs lets go of its own objects alone", async () => {
            const identityMap = new IdentityMap();
            const loadFailure = new Error("the first batch could not load");

            // Each work tracks one object, yields, then tracks another, so
            // the two interleave: the first rejects while the second is
            // still between its two.
            const [failingOutcome, completingOutcome] = await Promise.allSettled([
                TrackingCapture.around(async () =>
                {
                    trackNote(identityMap, "1");
                    await Promise.resolve();
                    trackNote(identityMap, "3");

                    throw loadFailure;
                }),
                TrackingCapture.around(async () =>
                {
                    trackNote(identityMap, "2");
                    await Promise.resolve();
                    await Promise.resolve();
                    trackNote(identityMap, "4");
                }),
            ]);

            if (failingOutcome.status === "fulfilled" || completingOutcome.status === "rejected")
            {
                throw new Error("The first work rejects and the second completes.");
            }

            expect(failingOutcome.reason).toBe(loadFailure);
            expect(heldKeys(identityMap, ["1", "2", "3", "4"])).toEqual(["2", "4"]);

            completingOutcome.value.capture.release();

            expect(heldKeys(identityMap, ["1", "2", "3", "4"])).toEqual([]);
        });

        test.each<readonly [string, unknown]>([
            ["a string", "the batch could not load"],
            ["undefined", undefined],
            ["null", null],
            ["a plain object", { reason: "the batch could not load" }],
        ])("a work that throws %s, which is no Error, rejects with that same value, after its objects are let go of", async (_description, thrownValue) => {
            const identityMap = new IdentityMap();

            const failure = await FailureCapture.rejection(async () => await TrackingCapture.around(async () =>
            {
                trackNote(identityMap, "1");

                throw thrownValue;
            }));

            expect(failure).toBe(thrownValue);
            expect(heldKeys(identityMap, ["1"])).toEqual([]);
        });
    });
});
