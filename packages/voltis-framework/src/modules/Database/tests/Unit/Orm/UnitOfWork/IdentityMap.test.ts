import { describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { IdentityMap } from "#voltis/modules/Database/Orm/UnitOfWork/IdentityMap";
import { PersistenceRegistry } from "#voltis/modules/Database/Orm/UnitOfWork/PersistenceRegistry";
import { ScopeEndReporter } from "#voltis/modules/Database/Orm/UnitOfWork/ScopeEndReporter";
import { UnitOfWorkSettings } from "#voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import { UnitOfWorkState } from "#voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import type { PersistenceBinding } from "#voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { TrackedObjectEntry } from "#voltis/modules/Database/Orm/Types/TrackedObjectEntry";

/**
 * One request scope's tracked objects, keyed by what each is tracked
 * as, its table and its normalised key: one key holds one object, so a
 * row read twice in a request comes back as the same object, and the
 * count the tracking warning reads follows every way an entry comes and
 * goes.
 */

const notes = table("notes", { id: serial().primaryKey(), body: text() });
const labels = table("labels", { id: serial().primaryKey(), name: text() });

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;

    public trackingBinding(): PersistenceBinding
    {
        return this.binding;
    }
}

class LabelRepository extends TableRepository<typeof labels>
{
    protected readonly table = labels;

    public trackingBinding(): PersistenceBinding
    {
        return this.binding;
    }
}

/** Stands in for an aggregate repository class, which keys what an entity over the same table is tracked as. */
class NoteEntityMapping {}

const noteRows = new NoteRepository().trackingBinding();
const labelRows = new LabelRepository().trackingBinding();
const noteEntities: PersistenceBinding = { ...noteRows, mapping: NoteEntityMapping };

const settings = UnitOfWorkSettings.fromConfig(undefined, undefined, false);
const owningStore = new RequestScopedInstanceStore();
const owningState = UnitOfWorkState.forStore(owningStore, owningStore, new PersistenceRegistry(), new ScopeEndReporter(settings), settings);

/** An entry tracking a fresh object, recorded under `normalisedKey`; the identity map never reads the record. */
function entryFor(normalisedKey: string, binding: PersistenceBinding = noteRows): TrackedObjectEntry
{
    return {
        trackedObject: { trackedUnder: normalisedKey },
        record: {
            owner: owningState,
            binding: binding,
            key: { cells: { id: normalisedKey }, heldCells: { id: normalisedKey }, normalised: normalisedKey },
            snapshot: {},
            ownedChildren: new Map(),
            isRetired: false,
        },
    };
}

/** An entry factory for `objectFor()` that counts how often it is asked for one. */
function countingFactory(entry: TrackedObjectEntry): { readonly create: () => TrackedObjectEntry; readonly calls: () => number }
{
    let factoryCalls = 0;

    return {
        create: () =>
        {
            factoryCalls += 1;

            return entry;
        },
        calls: () => factoryCalls,
    };
}

describe("IdentityMap", () => {
    describe("objectFor(): one key holds one object", () => {
        test("builds an entry only for a key it does not hold, then hands back the held object without building another", () => {
            const identityMap = new IdentityMap();
            const entry = entryFor("1");
            const factory = countingFactory(entry);

            const firstObject = identityMap.objectFor(noteRows, "1", factory.create);
            const secondObject = identityMap.objectFor(noteRows, "1", factory.create);

            expect(firstObject).toBe(entry.trackedObject);
            expect(secondObject).toBe(firstObject);
            expect(factory.calls()).toBe(1);
            expect(identityMap.size).toBe(1);
            expect(identityMap.findEntry(noteRows, "1")).toBe(entry);
        });

        test("the same key under another table, or tracked as another mapping over the same table, is another object", () => {
            const identityMap = new IdentityMap();

            const noteRow = identityMap.objectFor(noteRows, "1", () => entryFor("1"));
            const labelRow = identityMap.objectFor(labelRows, "1", () => entryFor("1", labelRows));
            const noteEntity = identityMap.objectFor(noteEntities, "1", () => entryFor("1", noteEntities));

            expect(new Set([noteRow, labelRow, noteEntity]).size).toBe(3);
            expect(identityMap.size).toBe(3);
            expect(identityMap.findEntry(noteRows, "1")?.trackedObject).toBe(noteRow);
            expect(identityMap.findEntry(labelRows, "1")?.trackedObject).toBe(labelRow);
            expect(identityMap.findEntry(noteEntities, "1")?.trackedObject).toBe(noteEntity);
        });

        test("keys are matched exactly as given, so the caller's normalised form decides what meets: '1', '01', ' 1' and '' are four keys", () => {
            const identityMap = new IdentityMap();
            const spellings = ["1", "01", " 1", ""];

            const objects = spellings.map((spelling) => identityMap.objectFor(noteRows, spelling, () => entryFor(spelling)));

            expect(new Set(objects).size).toBe(4);
            expect(identityMap.size).toBe(4);
        });

        test("a key spelled like an object's own property names holds an entry of its own and touches no other key", () => {
            const identityMap = new IdentityMap();
            const propertyNameKeys = ["__proto__", "constructor", "toString", "hasOwnProperty"];

            const objects = propertyNameKeys.map((propertyNameKey) => identityMap.objectFor(noteRows, propertyNameKey, () => entryFor(propertyNameKey)));

            expect(new Set(objects).size).toBe(4);
            expect(identityMap.size).toBe(4);
            expect(identityMap.findEntry(noteRows, "valueOf")).toBeNull();
            expect(Object.hasOwn(Object.prototype, "trackedObject")).toBe(false);
        });
    });

    describe("findEntry()", () => {
        test("answers null for a key, a table or a mapping it holds nothing under", () => {
            const identityMap = new IdentityMap();

            identityMap.objectFor(noteRows, "1", () => entryFor("1"));

            expect(identityMap.findEntry(noteRows, "2")).toBeNull();
            expect(identityMap.findEntry(labelRows, "1")).toBeNull();
            expect(identityMap.findEntry(noteEntities, "1")).toBeNull();
            expect(new IdentityMap().findEntry(noteRows, "1")).toBeNull();
        });
    });

    describe("track()", () => {
        test("holds an entry for a key it does not hold, answering null, and counts it", () => {
            const identityMap = new IdentityMap();
            const entry = entryFor("7");

            expect(identityMap.track(noteRows, "7", entry)).toBeNull();
            expect(identityMap.findEntry(noteRows, "7")).toBe(entry);
            expect(identityMap.size).toBe(1);
        });

        test("over a held key, replaces the entry and hands back the one it replaced, counting the key once", () => {
            const identityMap = new IdentityMap();
            const loadedEntry = entryFor("7");
            const insertedEntry = entryFor("7");
            const factory = countingFactory(entryFor("7"));

            identityMap.track(noteRows, "7", loadedEntry);

            expect(identityMap.track(noteRows, "7", insertedEntry)).toBe(loadedEntry);
            expect(identityMap.size).toBe(1);
            expect(identityMap.findEntry(noteRows, "7")).toBe(insertedEntry);
            expect(identityMap.objectFor(noteRows, "7", factory.create)).toBe(insertedEntry.trackedObject);
            expect(factory.calls()).toBe(0);
        });
    });

    describe("forgetEntry() and forget()", () => {
        test("forgetEntry() drops the key's entry when it is the one named, and says it let it go", () => {
            const identityMap = new IdentityMap();
            const entry = entryFor("3");

            identityMap.track(noteRows, "3", entry);

            expect(identityMap.forgetEntry(noteRows, "3", entry)).toBe(true);
            expect(identityMap.findEntry(noteRows, "3")).toBeNull();
            expect(identityMap.size).toBe(0);
        });

        test("forgetEntry() of an entry another object has taken the key from leaves the key's new entry held, and says it let nothing go", () => {
            const identityMap = new IdentityMap();
            const displacedEntry = entryFor("3");
            const replacementEntry = entryFor("3");

            identityMap.track(noteRows, "3", displacedEntry);
            identityMap.track(noteRows, "3", replacementEntry);

            expect(identityMap.forgetEntry(noteRows, "3", displacedEntry)).toBe(false);
            expect(identityMap.findEntry(noteRows, "3")).toBe(replacementEntry);
            expect(identityMap.size).toBe(1);
        });

        test("forget() drops whatever the key holds, a replacement included", () => {
            const identityMap = new IdentityMap();

            identityMap.track(noteRows, "3", entryFor("3"));
            identityMap.track(noteRows, "3", entryFor("3"));
            identityMap.forget(noteRows, "3");

            expect(identityMap.findEntry(noteRows, "3")).toBeNull();
            expect(identityMap.size).toBe(0);
        });

        test("forgetting a key held nowhere changes nothing, and the count never drops below what is held", () => {
            const identityMap = new IdentityMap();
            const entry = entryFor("3");

            expect(identityMap.forgetEntry(noteRows, "3", entry)).toBe(false);
            identityMap.forget(labelRows, "3");
            identityMap.track(noteRows, "3", entry);
            identityMap.forget(noteRows, "4");
            identityMap.forgetEntry(noteRows, "4", entry);

            expect(identityMap.size).toBe(1);

            identityMap.forget(noteRows, "3");
            identityMap.forget(noteRows, "3");
            identityMap.forgetEntry(noteRows, "3", entry);

            expect(identityMap.size).toBe(0);
            expect([...identityMap.trackedEntries()]).toEqual([]);
        });
    });

    describe("forgetEntriesWhere()", () => {
        test("drops every entry the predicate picks, across mappings and tables and under whatever key holds it, keeps the rest, and the count follows", () => {
            const identityMap = new IdentityMap();
            const pickedNoteRow = entryFor("1");
            const keptNoteRow = entryFor("2");
            const pickedLabelRow = entryFor("1", labelRows);
            const pickedNoteEntity = entryFor("1", noteEntities);

            // Recorded under "3" and held under "9": the key the map holds
            // it under is the one it leaves.
            const pickedUnderAnotherKey = entryFor("3");
            const pickedEntries = new Set([pickedNoteRow, pickedLabelRow, pickedNoteEntity, pickedUnderAnotherKey]);

            identityMap.track(noteRows, "1", pickedNoteRow);
            identityMap.track(noteRows, "2", keptNoteRow);
            identityMap.track(labelRows, "1", pickedLabelRow);
            identityMap.track(noteEntities, "1", pickedNoteEntity);
            identityMap.track(noteRows, "9", pickedUnderAnotherKey);
            identityMap.forgetEntriesWhere((entry) => pickedEntries.has(entry));

            expect(identityMap.size).toBe(1);
            expect([...identityMap.trackedEntries()]).toEqual([keptNoteRow]);
            expect(identityMap.findEntry(noteRows, "1")).toBeNull();
            expect(identityMap.findEntry(labelRows, "1")).toBeNull();
            expect(identityMap.findEntry(noteEntities, "1")).toBeNull();
            expect(identityMap.findEntry(noteRows, "9")).toBeNull();
            expect(identityMap.findEntry(noteRows, "2")).toBe(keptNoteRow);
        });

        test("a predicate that picks nothing, or a map that holds nothing, changes nothing", () => {
            const identityMap = new IdentityMap();
            const emptyIdentityMap = new IdentityMap();
            const entry = entryFor("1");

            identityMap.track(noteRows, "1", entry);
            identityMap.forgetEntriesWhere(() => false);
            emptyIdentityMap.forgetEntriesWhere(() => true);

            expect(identityMap.size).toBe(1);
            expect(identityMap.findEntry(noteRows, "1")).toBe(entry);
            expect(emptyIdentityMap.size).toBe(0);
        });

        test("keys spelled like an object's own property names, and the empty key, are dropped like any other, and touch no other key", () => {
            const identityMap = new IdentityMap();
            const awkwardKeys = ["__proto__", "constructor", "toString", ""];
            const keptEntry = entryFor("1");

            for (const awkwardKey of awkwardKeys)
            {
                identityMap.track(noteRows, awkwardKey, entryFor(awkwardKey));
            }

            identityMap.track(noteRows, "1", keptEntry);
            identityMap.forgetEntriesWhere((entry) => entry !== keptEntry);

            expect(identityMap.size).toBe(1);
            expect(awkwardKeys.map((awkwardKey) => identityMap.findEntry(noteRows, awkwardKey))).toEqual([null, null, null, null]);
            expect(identityMap.findEntry(noteRows, "1")).toBe(keptEntry);
        });

        test("a key it dropped holds an entry again, counted once, when a later read tracks one", () => {
            const identityMap = new IdentityMap();
            const droppedEntry = entryFor("1");
            const rebuiltEntry = entryFor("1");
            const factory = countingFactory(rebuiltEntry);

            identityMap.track(noteRows, "1", droppedEntry);
            identityMap.forgetEntriesWhere((entry) => entry === droppedEntry);

            expect(identityMap.objectFor(noteRows, "1", factory.create)).toBe(rebuiltEntry.trackedObject);
            expect(factory.calls()).toBe(1);
            expect(identityMap.size).toBe(1);
        });
    });

    describe("trackedEntries() and clear()", () => {
        test("trackedEntries() lists every entry held, across mappings and tables, and follows what is forgotten", () => {
            const identityMap = new IdentityMap();
            const heldEntries = [entryFor("1"), entryFor("1", labelRows), entryFor("1", noteEntities)];

            identityMap.track(noteRows, "1", heldEntries[0]!);
            identityMap.track(labelRows, "1", heldEntries[1]!);
            identityMap.track(noteEntities, "1", heldEntries[2]!);

            expect(new Set(identityMap.trackedEntries())).toEqual(new Set(heldEntries));

            identityMap.forget(labelRows, "1");

            expect(new Set(identityMap.trackedEntries())).toEqual(new Set([heldEntries[0], heldEntries[2]]));
        });

        test("clear() drops every entry and the count, so a later objectFor() builds afresh", () => {
            const identityMap = new IdentityMap();

            identityMap.track(noteRows, "1", entryFor("1"));
            identityMap.track(labelRows, "2", entryFor("2", labelRows));
            identityMap.clear();

            const rebuiltEntry = entryFor("1");
            const factory = countingFactory(rebuiltEntry);

            expect(identityMap.size).toBe(0);
            expect([...identityMap.trackedEntries()]).toEqual([]);
            expect(identityMap.findEntry(noteRows, "1")).toBeNull();
            expect(identityMap.objectFor(noteRows, "1", factory.create)).toBe(rebuiltEntry.trackedObject);
            expect(factory.calls()).toBe(1);
            expect(identityMap.size).toBe(1);
        });
    });
});
