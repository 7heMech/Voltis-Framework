import { describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { PersistenceRegistry } from "@voltis/modules/Database/Orm/UnitOfWork/PersistenceRegistry";
import { ScopeEndReporter } from "@voltis/modules/Database/Orm/UnitOfWork/ScopeEndReporter";
import { UnitOfWorkSettings } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { GarbageCollectionProbe } from "@voltis/modules/Testing/Internal/Assertions/GarbageCollectionProbe";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";

/**
 * Why the registry is a `WeakMap`, and why it must stay one.
 *
 * Each request's unit of work is its own: its identity map, its staged
 * writes and its callbacks live in the request's scope and are dropped
 * when the request ends, so a request is never handed another request's
 * objects, and its commit writes only what it staged. The one thing the
 * engine, which serves every request for the life of the server, keeps
 * across requests is this registry: a record for each tracked object —
 * the key it was loaded under, its snapshot, the parts it owned and the
 * request that owns it — which is how a request is refused an object
 * another request loaded. It answers only for an object the caller
 * already holds, and never lists what it holds.
 *
 * Keyed weakly, a record lives exactly as long as its object: once a
 * request has ended and the application lets the object go, the object,
 * its record and its snapshot are all collected. Keyed strongly, the
 * registry would keep every row every request ever read, each with a
 * copy of its cells, until the process exits: a leak that grows with
 * traffic, and one no other check notices, since every other behaviour
 * of the unit of work is the same.
 *
 * A record also refers back to its own object, through its entry's
 * `trackedObject`. A `WeakMap` still lets the pair go, since an entry
 * reachable only through its own key does not keep that key alive; a
 * `Map`, or any list beside it, never would.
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

/**
 * Tracks one row in a request's state over `registry`, ends the request,
 * and hands back a weak reference to the row: once this returns, only
 * the registry, if anything, can hold it.
 */
function trackARowInAnEndedRequest(registry: PersistenceRegistry): WeakRef<object>
{
    const store = new RequestScopedInstanceStore();
    const state = UnitOfWorkState.forStore(store, store, registry, new ScopeEndReporter(settings), settings);
    const storedRow = { id: 1, body: "first" };
    const key = noteRows.readKey(storedRow);

    if (key === null)
    {
        throw new Error("A stored row in this suite always holds its key.");
    }

    // Tracked as the request's own code reads a row: in a frame of its store.
    const trackedRow = runInTestRequestScope(() => state.trackLoaded(noteRows, key, storedRow, () => ({ ...storedRow })), { store });

    if (registry.recordFor(trackedRow) === null)
    {
        throw new Error("The registry records every object a request tracks.");
    }

    state.end({ outcome: "completed" });

    return new WeakRef(trackedRow);
}

describe("PersistenceRegistry", () => {
    test("records objects weakly: once their requests have ended and nothing else holds them, the objects go, their records and snapshots with them, though the registry lives on", async () => {
        // The registry is held to the end of the case, as the engine holds
        // it for the life of the process, so a row can go only if the
        // registry lets go of it. The requests repeat, and the last is not
        // asked about, since the runtime may still hold what the most
        // recent work touched; a strong map would hold every one.
        const registry = new PersistenceRegistry();

        const stillHeld = await GarbageCollectionProbe.earlierRunsStillHeld(() => trackARowInAnEndedRequest(registry));

        expect(stillHeld).toEqual([]);

        // Read after the probe, so every collection ran with the registry still held.
        expect(registry).toBeInstanceOf(PersistenceRegistry);
    }, 15_000);
});
