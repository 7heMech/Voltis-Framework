import { describe, expect, test } from "bun:test";

import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { StagedSet } from "@voltis/modules/Database/Orm/UnitOfWork/StagedSet";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";

/**
 * What a commit takes out of the staged set once it is done with its
 * entries: exactly the entries it took, so it never writes them twice,
 * while anything staged during the commit stays for the next one.
 */

const notes = table("notes", {
    id: serial().primaryKey(),
    body: text(),
});

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;

    public stagingBinding(): PersistenceBinding
    {
        return this.binding;
    }
}

const binding = new NoteRepository().stagingBinding();

describe("StagedSet.clearCommitted()", () => {
    test("removes the entries a commit took, so the next commit does not write them again", () => {
        const stagedSet = new StagedSet();
        const firstNote = { body: "first" };
        const secondNote = { body: "second" };

        stagedSet.stage(firstNote, binding);
        stagedSet.stage(secondNote, binding);
        stagedSet.clearCommitted(stagedSet.entries());

        expect(stagedSet.size).toBe(0);
    });

    test("keeps an object staged again with the same operation while its commit ran, so the next commit writes its later changes", () => {
        const stagedSet = new StagedSet();
        const note = { body: "first version" };

        stagedSet.stage(note, binding);

        const committedEntries = stagedSet.entries();

        // Edited and staged again, with no unstage, while that commit runs.
        note.body = "edited during the commit";
        stagedSet.stage(note, binding);
        stagedSet.clearCommitted(committedEntries);

        // Regression: staging a saved object again kept its entry, so the
        // running commit cleared it and the edit was never written.
        expect(stagedSet.size).toBe(1);
        expect(stagedSet.operationFor(note)).toBe("save");
    });

    test("keeps an object whose staged operation changed while its commit ran, under the new operation", () => {
        const stagedSet = new StagedSet();
        const note = { id: 1, body: "loaded" };

        stagedSet.stage(note, binding);

        const committedEntries = stagedSet.entries();

        stagedSet.remove(note, binding, "tracked");
        stagedSet.clearCommitted(committedEntries);

        expect(stagedSet.operationFor(note)).toBe("remove");
    });

    test("leaves an object staged after the commit took its entries untouched", () => {
        const stagedSet = new StagedSet();
        const committedNote = { body: "committed" };
        const laterNote = { body: "later" };

        stagedSet.stage(committedNote, binding);

        const committedEntries = stagedSet.entries();

        stagedSet.stage(laterNote, binding);
        stagedSet.clearCommitted(committedEntries);

        expect(stagedSet.entries().map((entry) => entry.stagedObject)).toEqual([laterNote]);
    });
});

describe("StagedSet.stage()", () => {
    test("staging an object again keeps its first position in staging order", () => {
        const stagedSet = new StagedSet();
        const firstNote = { body: "first" };
        const secondNote = { body: "second" };

        stagedSet.stage(firstNote, binding);
        stagedSet.stage(secondNote, binding);
        stagedSet.stage(firstNote, binding);

        expect(stagedSet.entries().map((entry) => entry.stagedObject)).toEqual([firstNote, secondNote]);
    });
});

describe("what the next commit does once a later call changes a staged write", () => {
    /** Applies each call to one object in turn: `stage` saves, the rest name their own verb. */
    function operationAfter(persistence: "new" | "tracked", calls: readonly ("stage" | "remove" | "hardDelete" | "restore")[]): string | null
    {
        const stagedSet = new StagedSet();
        const note = persistence === "tracked" ? { id: 1, body: "loaded" } : { body: "new" };

        for (const call of calls)
        {
            if (call === "stage")
            {
                stagedSet.stage(note, binding);
            }
            else
            {
                stagedSet[call](note, binding, persistence);
            }
        }

        return stagedSet.operationFor(note);
    }

    test.each([
        // A restore saves the object too, so staging it afterwards keeps the restore.
        [["stage", "restore"], "restore"],
        [["restore", "stage"], "restore"],
        [["restore", "remove"], "remove"],
        [["remove", "restore"], "restore"],
        [["restore", "hardDelete"], "hard-delete"],
        [["hardDelete", "restore"], "restore"],
        // Staging cancels a staged removal of either kind.
        [["remove", "stage"], "save"],
        [["hardDelete", "stage"], "save"],
        // The later removal wins, whichever kind it is.
        [["remove", "hardDelete"], "hard-delete"],
        [["hardDelete", "remove"], "remove"],
    ] as const)("a tracked object after %j is staged to %s", (calls, expectedOperation) => {
        expect(operationAfter("tracked", calls)).toBe(expectedOperation);
    });

    test.each([
        // Nothing of a new object is stored: removing it of either kind takes back its save.
        [["stage", "remove"], null],
        [["stage", "hardDelete"], null],
        [["hardDelete"], null],
        // Nor is anything of it retired: restoring it saves it, as restoring
        // a live object does, whether or not it was staged before.
        [["stage", "restore"], "save"],
        [["restore"], "save"],
        [["restore", "remove"], null],
    ] as const)("a new object after %j is staged to %s", (calls, expectedOperation) => {
        expect(operationAfter("new", calls)).toBe(expectedOperation);
    });

    test("an entry keeps its first position when a restore or a hard delete changes its operation", () => {
        const stagedSet = new StagedSet();
        const firstNote = { id: 1, body: "first" };
        const secondNote = { id: 2, body: "second" };
        const thirdNote = { id: 3, body: "third" };

        stagedSet.stage(firstNote, binding);
        stagedSet.stage(secondNote, binding);
        stagedSet.stage(thirdNote, binding);
        stagedSet.restore(firstNote, binding, "tracked");
        stagedSet.hardDelete(secondNote, binding, "tracked");

        expect(stagedSet.entries().map((entry) => [entry.stagedObject, entry.operation])).toEqual([
            [firstNote, "restore"],
            [secondNote, "hard-delete"],
            [thirdNote, "save"],
        ]);
    });

    test("a restore staged again while its commit ran stays staged for the next commit", () => {
        const stagedSet = new StagedSet();
        const note = { id: 1, body: "retired" };

        stagedSet.restore(note, binding, "tracked");

        const committedEntries = stagedSet.entries();

        stagedSet.restore(note, binding, "tracked");
        stagedSet.clearCommitted(committedEntries);

        expect(stagedSet.operationFor(note)).toBe("restore");
    });
});
