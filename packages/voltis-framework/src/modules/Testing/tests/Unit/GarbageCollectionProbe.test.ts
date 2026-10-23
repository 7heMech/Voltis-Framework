import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { GarbageCollectionProbe } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";

/**
 * The probe tells an object nothing holds from one something does:
 * the first it reports collected, stopping at the first attempt that
 * finds it gone; the second it reports held, once every attempt has
 * forced a collection and found it still there.
 */

/** An object only the returned `WeakRef` reaches, built in a frame that is gone once it returns. */
function unreferencedTarget(): WeakRef<object>
{
    return new WeakRef({ payload: new Array(1_000).fill("unreferenced") });
}

const collectionSpies: { mockRestore(): void }[] = [];

/** Counts the full collections forced for the rest of the case, while still forcing them. */
function countForcedCollections(): { readonly calls: () => number }
{
    const collectionSpy = spyOn(Bun, "gc");

    collectionSpies.push(collectionSpy);

    return { calls: () => collectionSpy.mock.calls.filter((callArguments) => callArguments[0] === true).length };
}

afterEach(() =>
{
    for (const collectionSpy of collectionSpies.splice(0))
    {
        collectionSpy.mockRestore();
    }
});

describe("GarbageCollectionProbe.collects()", () => {
    test("reports an object nothing holds as collected, stopping at the first attempt that finds it gone", async () => {
        const forcedCollections = countForcedCollections();

        expect(await GarbageCollectionProbe.collects(unreferencedTarget())).toBe(true);
        expect(forcedCollections.calls()).toBeLessThan(50);
    });

    test("reports an object still held as not collected, once each of its attempts has forced a collection", async () => {
        const heldTarget = { payload: new Array(1_000).fill("held") };
        const forcedCollections = countForcedCollections();

        expect(await GarbageCollectionProbe.collects(new WeakRef(heldTarget), { attempts: 3, intervalMs: 1 })).toBe(false);
        expect(forcedCollections.calls()).toBe(3);

        // Held to the end, so every attempt above found it still there.
        expect(heldTarget.payload).toHaveLength(1_000);
    });

    test("finds an object collected once the last thing holding it lets it go", async () => {
        const holder: { target: object | null } = { target: { payload: new Array(1_000).fill("released") } };
        const reference = new WeakRef(holder.target!);

        expect(await GarbageCollectionProbe.collects(reference, { attempts: 2, intervalMs: 1 })).toBe(false);

        holder.target = null;

        expect(await GarbageCollectionProbe.collects(reference)).toBe(true);
    });
});
