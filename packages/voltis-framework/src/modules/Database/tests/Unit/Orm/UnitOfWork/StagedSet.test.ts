import { describe, expect, test } from "bun:test";

import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { StagedSet } from "#voltis/modules/Database/Orm/UnitOfWork/StagedSet";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { SeededModelCheck } from "#voltis/modules/Testing/Internal/ModelCheck/SeededModelCheck";
import type { PersistenceBinding } from "#voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { StagedEntry } from "#voltis/modules/Database/Orm/Types/StagedEntry";
import type { StagedOperation } from "#voltis/modules/Database/Orm/Types/StagedOperation";
import type { StagingPersistence } from "#voltis/modules/Database/Orm/Types/StagingPersistence";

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

type StagingVerb = "stage" | "remove" | "hardDelete" | "restore" | "unstage";

/** Where an object starts: new or tracked, and what is staged for it, if anything. */
type StagingStart = {
    readonly persistence: StagingPersistence;
    readonly staged: StagedOperation | null;
};

const STAGING_VERBS: readonly StagingVerb[] = ["stage", "remove", "hardDelete", "restore", "unstage"];

const STAGING_STARTS: readonly StagingStart[] = [
    { persistence: "new", staged: null },
    { persistence: "new", staged: "save" },
    { persistence: "tracked", staged: null },
    { persistence: "tracked", staged: "save" },
    { persistence: "tracked", staged: "remove" },
    { persistence: "tracked", staged: "hard-delete" },
    { persistence: "tracked", staged: "restore" },
];

/**
 * What the next commit does to an object after each verb, written out
 * from the staging state machine: `stage` saves, and cancels a staged
 * removal of either kind, but keeps a staged restore, which saves too;
 * a removal of either kind drops a new object's save, since nothing of
 * it is stored, and otherwise the later removal wins; `restore` saves a
 * new object, which has nothing retired, and otherwise stages the
 * restore; `unstage` takes the object out of the next commit.
 */
function stagedAfter(start: StagingStart, verb: StagingVerb): StagedOperation | null
{
    switch (verb)
    {
        case "stage":
            return start.staged === "restore" ? "restore" : "save";
        case "remove":
            return start.persistence === "new" ? null : "remove";
        case "hardDelete":
            return start.persistence === "new" ? null : "hard-delete";
        case "restore":
            return start.persistence === "new" ? "save" : "restore";
        case "unstage":
            return null;
    }
}

/**
 * Whether a verb leaves a fresh entry, which a commit already running
 * with the object's earlier entry does not clear, so the next commit
 * writes it: every verb that stages anything does, except a removal of
 * the kind already staged, which has nothing new to write.
 */
function leavesFreshEntry(start: StagingStart, verb: StagingVerb): boolean
{
    const stagedNext = stagedAfter(start, verb);

    if (stagedNext === null)
    {
        return false;
    }

    const isRepeatedRemoval = (verb === "remove" || verb === "hardDelete") && start.staged === stagedNext;

    return isRepeatedRemoval === false;
}

/** Calls `verb` on `stagedSet` for an object, passing the persistence the unit of work classified it with. */
function callVerb(stagedSet: StagedSet, verb: StagingVerb, stagedObject: object, persistence: StagingPersistence): void
{
    if (verb === "stage")
    {
        stagedSet.stage(stagedObject, binding);
    }
    else if (verb === "unstage")
    {
        stagedSet.unstage(stagedObject);
    }
    else
    {
        stagedSet[verb](stagedObject, binding, persistence);
    }
}

/** Stages `start.staged` for an object, through the verb that stages it. */
function stageStart(stagedSet: StagedSet, stagedObject: object, start: StagingStart): void
{
    const verbStaging: Record<StagedOperation, StagingVerb> = { "save": "stage", "remove": "remove", "hard-delete": "hardDelete", "restore": "restore" };

    if (start.staged !== null)
    {
        callVerb(stagedSet, verbStaging[start.staged], stagedObject, start.persistence);
    }
}

/**
 * The staged set as the staging table says it must be: each object's
 * operation, in the order objects were first staged, with a generation
 * that moves on whenever a verb leaves a fresh entry, so a commit that
 * took a snapshot clears an object only when nothing fresh was staged
 * for it since.
 */
class StagingModel
{
    private readonly entries: Map<object, { readonly operation: StagedOperation; readonly generation: number }> = new Map();
    private nextGeneration: number = 1;

    public apply(stagedObject: object, persistence: StagingPersistence, verb: StagingVerb): void
    {
        const start: StagingStart = { persistence, staged: this.entries.get(stagedObject)?.operation ?? null };
        const stagedNext = stagedAfter(start, verb);

        if (stagedNext === null)
        {
            this.entries.delete(stagedObject);
            return;
        }

        if (leavesFreshEntry(start, verb))
        {
            this.entries.set(stagedObject, { operation: stagedNext, generation: this.nextGeneration });
            this.nextGeneration += 1;
        }
    }

    public snapshot(): ReadonlyMap<object, number>
    {
        return new Map([...this.entries].map(([stagedObject, entry]) => [stagedObject, entry.generation]));
    }

    public clearCommitted(snapshot: ReadonlyMap<object, number>): void
    {
        for (const [stagedObject, generation] of snapshot)
        {
            if (this.entries.get(stagedObject)?.generation === generation)
            {
                this.entries.delete(stagedObject);
            }
        }
    }

    public operations(): readonly (readonly [object, StagedOperation])[]
    {
        return [...this.entries].map(([stagedObject, entry]) => [stagedObject, entry.operation] as const);
    }
}

/** A step of the model check: a verb on one object, or a commit taking or clearing its entries. */
type ModelCheckStep =
    | { readonly kind: "verb"; readonly verb: StagingVerb; readonly objectIndex: number }
    | { readonly kind: "commit-takes-entries" }
    | { readonly kind: "commit-clears-entries" };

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

describe("the staging table, cell by cell", () => {
    const cells = STAGING_STARTS.flatMap((start) => STAGING_VERBS.map((verb) => [
        `${start.persistence}, ${start.staged ?? "unstaged"}`,
        verb,
        start,
        stagedAfter(start, verb) ?? "unstaged",
    ] as const));

    test.each(cells)("an object %s, then %s, is %s", (_, verb, start) => {
        const stagedSet = new StagedSet();
        const stagedObject = start.persistence === "tracked" ? { id: 1, body: "loaded" } : { body: "new" };

        stageStart(stagedSet, stagedObject, start);
        callVerb(stagedSet, verb, stagedObject, start.persistence);

        expect(stagedSet.operationFor(stagedObject)).toBe(stagedAfter(start, verb));
        expect(stagedSet.size).toBe(stagedAfter(start, verb) === null ? 0 : 1);
    });

    test.each(cells.filter(([, , start]) => start.staged !== null))("a commit running with the entry of an object %s keeps a %s staged for the next one only when it leaves a fresh entry", (_, verb, start) => {
        const stagedSet = new StagedSet();
        const stagedObject = start.persistence === "tracked" ? { id: 1, body: "loaded" } : { body: "new" };

        stageStart(stagedSet, stagedObject, start);

        const committedEntries: readonly StagedEntry[] = stagedSet.entries();

        callVerb(stagedSet, verb, stagedObject, start.persistence);
        stagedSet.clearCommitted(committedEntries);

        expect(stagedSet.operationFor(stagedObject)).toBe(leavesFreshEntry(start, verb) ? stagedAfter(start, verb) : null);
    });
});

describe("the staging state machine, model-checked over seeded sequences", () => {
    // Fixed seeds, so every run checks the same sequences; a failure names
    // its seed and every step, so it replays exactly.
    const SEEDS: readonly number[] = Array.from({ length: 40 }, (_, index) => index + 1);
    const STEPS_PER_SEED = 80;

    test("every verb, in any order, with commits taking and clearing entries between them, leaves the set the staging table says", async () => {
        await SeededModelCheck.run(SEEDS, ({ random, recordStep }) =>
        {
            const persistences: readonly StagingPersistence[] = ["new", "new", "tracked", "tracked"];
            const stagedObjects = persistences.map((persistence, index) => persistence === "tracked" ? { id: index, body: "loaded" } : { body: `new ${index}` });
            const stagedSet = new StagedSet();
            const model = new StagingModel();
            let runningCommit: { readonly entries: readonly StagedEntry[]; readonly snapshot: ReadonlyMap<object, number> } | null = null;

            for (let stepIndex = 0; stepIndex < STEPS_PER_SEED; stepIndex += 1)
            {
                // A request runs one commit at a time, so a commit takes its
                // entries only when none is running.
                const steps: readonly ModelCheckStep[] = [
                    ...STAGING_VERBS.flatMap((verb) => stagedObjects.map((_, objectIndex) => ({ kind: "verb" as const, verb, objectIndex }))),
                    runningCommit === null ? { kind: "commit-takes-entries" as const } : { kind: "commit-clears-entries" as const },
                ];
                const step = random.pick(steps);

                if (step.kind === "verb")
                {
                    const stagedObject = stagedObjects[step.objectIndex] as object;
                    const persistence = persistences[step.objectIndex] as StagingPersistence;

                    recordStep(`${step.verb}(object ${step.objectIndex}, ${persistence})`);
                    callVerb(stagedSet, step.verb, stagedObject, persistence);
                    model.apply(stagedObject, persistence, step.verb);
                }
                else if (step.kind === "commit-takes-entries")
                {
                    recordStep("a commit takes the staged entries");
                    runningCommit = { entries: stagedSet.entries(), snapshot: model.snapshot() };
                }
                else if (runningCommit !== null)
                {
                    recordStep("the running commit clears the entries it took");
                    stagedSet.clearCommitted(runningCommit.entries);
                    model.clearCommitted(runningCommit.snapshot);
                    runningCommit = null;
                }

                // Compared by each object's index, so two objects are never taken for one.
                const byIndex = (operations: readonly (readonly [object, StagedOperation])[]): string =>
                    operations.map(([stagedObject, operation]) => `object ${stagedObjects.indexOf(stagedObject as never)}: ${operation}`).join(", ") || "nothing staged";
                const implementationOperations = stagedSet.entries().map((entry) => [entry.stagedObject, entry.operation] as const);

                if (byIndex(implementationOperations) !== byIndex(model.operations()) || stagedSet.size !== model.operations().length)
                {
                    throw new Error(`the staged set holds ${byIndex(implementationOperations)}, where the staging table says ${byIndex(model.operations())}`);
                }
            }
        });
    });
});
