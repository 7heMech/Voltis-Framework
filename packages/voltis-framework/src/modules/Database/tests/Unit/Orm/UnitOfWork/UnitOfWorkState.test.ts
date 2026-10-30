import { describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import type { ScopeOutcome } from "@voltis/modules/Container/Types/ScopeOutcome";
import { CrossRequestEntityError } from "@voltis/modules/Database/Errors/CrossRequestEntityError";
import { StagedWritesPendingError } from "@voltis/modules/Database/Errors/StagedWritesPendingError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { PrimaryKeyMatcher } from "@voltis/modules/Database/Orm/Repositories/Internal/PrimaryKeyMatcher";
import { PersistenceRegistry } from "@voltis/modules/Database/Orm/UnitOfWork/PersistenceRegistry";
import { ScopeEndReporter } from "@voltis/modules/Database/Orm/UnitOfWork/ScopeEndReporter";
import { UnitOfWorkSettings } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { inTestRequestScope, runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";

/**
 * One request scope's unit of work: created on the scope's first use
 * and ended with it, and the judge of what a staging or removal call
 * may write — refusing a plain object no repository handed out, one
 * another unit of work loaded, one this request holds somewhere else,
 * and an untracked object holding a key only the database could have
 * given it, named as one whose row a commit of the scope deleted when
 * one did, each before anything is staged. These states run with no
 * request frame, so another request's object, which its own refusal
 * stops first, is covered in the request-owned objects suite.
 */

const notes = table("notes", { id: serial().primaryKey(), body: text() });
const labels = table("labels", { id: serial().primaryKey(), name: text() });
const accounts = table("accounts", { id: idPrimaryKey(), email: text() });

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

class AccountRepository extends TableRepository<typeof accounts>
{
    protected readonly table = accounts;

    public trackingBinding(): PersistenceBinding
    {
        return this.binding;
    }
}

/** Stands in for an aggregate repository class, which keys what an entity over the same table is tracked as. */
class NoteEntityMapping {}

/** An entity the stand-in mapping tracks, named as an error names it. */
class Note
{
    public static readonly displayName: string = "Note";

    public id: number;
    public body: string;

    public constructor(id: number, body: string)
    {
        this.id = id;
        this.body = body;
    }
}

const noteRows = new NoteRepository().trackingBinding();
const labelRows = new LabelRepository().trackingBinding();
const accountRows = new AccountRepository().trackingBinding();
const noteEntities: PersistenceBinding = { ...noteRows, mapping: NoteEntityMapping };

const settings = UnitOfWorkSettings.fromConfig(undefined, undefined, false);

type RemovalVerb = "remove" | "hardDelete" | "restore";
type ClassifyingVerb = "stage" | RemovalVerb;

const CLASSIFYING_VERBS: readonly ClassifyingVerb[] = ["stage", "remove", "hardDelete", "restore"];

/** A report taken when a scope ends: the outcome, and what the state still held at that moment. */
type TakenReport = {
    readonly outcome: ScopeOutcome;
    readonly trackedObjectCount: number;
    readonly stagedWriteCount: number;
};

/** A reporter that records each report it is asked for, in place of the warnings. */
class RecordingScopeEndReporter extends ScopeEndReporter
{
    public readonly takenReports: TakenReport[] = [];

    public constructor()
    {
        super(settings);
    }

    public override report(state: UnitOfWorkState, outcome: ScopeOutcome): void
    {
        this.takenReports.push({ outcome: outcome, trackedObjectCount: state.identityMap.size, stagedWriteCount: state.stagedSet.size });
    }
}

/** A reporter whose report fails, as a broken log transport would make it. */
class FailingScopeEndReporter extends ScopeEndReporter
{
    public readonly failure: Error = new Error("The request-end report could not be written.");

    public constructor()
    {
        super(settings);
    }

    public override report(): void
    {
        throw this.failure;
    }
}

/**
 * A fresh scope's state over `registry`, which states of other scopes
 * may share, as every request shares the engine's. It has a store of its
 * own and belongs to the request the test runs as, as a command called
 * in-process belongs to its caller's: two states of one test are two
 * units of work of one request.
 */
function stateOf(registry: PersistenceRegistry = new PersistenceRegistry(), reporter: ScopeEndReporter = new RecordingScopeEndReporter()): UnitOfWorkState
{
    const store = new RequestScopedInstanceStore();

    return UnitOfWorkState.forStore(store, RequestScope.requireFrame().requestScopedInstanceStore, registry, reporter, settings);
}

/** Tracks `storedRow` in `state` as a read through `binding` would, with a copy as the object handed out. */
function load(state: UnitOfWorkState, binding: PersistenceBinding, storedRow: DatabaseRow, materialise: () => object = () => ({ ...storedRow })): object
{
    const key = binding.readKey(storedRow);

    if (key === null)
    {
        throw new Error("A stored row in this suite always holds its key.");
    }

    return state.trackLoaded(binding, key, storedRow, materialise);
}

/** Calls a classifying verb on `state`. */
function callVerb(state: UnitOfWorkState, verb: ClassifyingVerb, persistedObject: object, binding: PersistenceBinding): void
{
    state[verb](persistedObject, binding);
}

describe("UnitOfWorkState.forStore(): one state per scope", () => {
    test("the first use creates the state and stores it under its framework key, and every later use in the scope gets that one", () => {
        const store = new RequestScopedInstanceStore();
        const registry = new PersistenceRegistry();
        const reporter = new RecordingScopeEndReporter();

        const firstUse = UnitOfWorkState.forStore(store, store, registry, reporter, settings);
        const laterUse = UnitOfWorkState.forStore(store, store, registry, reporter, settings);

        expect(laterUse).toBe(firstUse);
        expect(store.get(UnitOfWorkState.STORE_KEY)).toBe(firstUse);
        expect(firstUse.isEnded).toBe(false);
    });

    test("two first uses started together in one scope share one state", async () => {
        const store = new RequestScopedInstanceStore();
        const registry = new PersistenceRegistry();
        const reporter = new RecordingScopeEndReporter();
        const firstUseLater = async (): Promise<UnitOfWorkState> =>
        {
            await Promise.resolve();

            return UnitOfWorkState.forStore(store, store, registry, reporter, settings);
        };

        const [oneUse, otherUse] = await Promise.all([firstUseLater(), firstUseLater()]);

        expect(otherUse).toBe(oneUse);
    });

    test("each scope's store gets a state of its own", inTestRequestScope(() => {
        const registry = new PersistenceRegistry();

        expect(stateOf(registry)).not.toBe(stateOf(registry));
    }));

    test("the scope's end reports once with its outcome, however often the scope used its state", () => {
        const store = new RequestScopedInstanceStore();
        const registry = new PersistenceRegistry();
        const reporter = new RecordingScopeEndReporter();

        for (let use = 0; use < 3; use += 1)
        {
            UnitOfWorkState.forStore(store, store, registry, reporter, settings);
        }

        store.dispose({ outcome: "failed", reason: "disconnected" });

        expect(reporter.takenReports.map((takenReport) => takenReport.outcome)).toEqual([{ outcome: "failed", reason: "disconnected" }]);
    });

    test("the scope's end ends the state it created, though the store has dropped its instances by the time it runs", () => {
        const store = new RequestScopedInstanceStore();
        const state = UnitOfWorkState.forStore(store, store, new PersistenceRegistry(), new RecordingScopeEndReporter(), settings);

        runInTestRequestScope(() => load(state, noteRows, { id: 1, body: "first" }), { store });
        store.dispose({ outcome: "completed" });

        expect(state.isEnded).toBe(true);
        expect(state.identityMap.size).toBe(0);
    });
});

describe("UnitOfWorkState callback captures", () => {
    test("a capture keeps its own entries when the same function is queued again later", inTestRequestScope(() => {
        const state = stateOf(new PersistenceRegistry());
        const notify = (): void => undefined;

        state.queueAfterCommit(notify, null);

        const capturedCallbacks = state.captureAfterCommitCallbacks();

        state.queueAfterCommit(notify, null);

        expect(capturedCallbacks).toHaveLength(1);
        expect(state.waitingAfterCommitCallbackCount).toBe(2);
        expect(state.takeAfterCommitCallbacks(capturedCallbacks)).toEqual([notify]);
        expect(state.waitingAfterCommitCallbackCount).toBe(1);
        expect(state.takeAfterCommitCallbacks(state.captureAfterCommitCallbacks())).toEqual([notify]);
        expect(state.takeAfterCommitCallbacks(capturedCallbacks)).toEqual([]);
    }));

    test("discarding a captured entry never hands it back, even when its function is queued again", inTestRequestScope(() => {
        const state = stateOf(new PersistenceRegistry());
        const notify = (): void => undefined;

        state.queueAfterCommit(notify, null);

        const capturedCallbacks = state.captureAfterCommitCallbacks();

        state.discard();
        state.queueAfterCommit(notify, null);

        expect(state.takeAfterCommitCallbacks(capturedCallbacks)).toEqual([]);
        expect(state.waitingAfterCommitCallbackCount).toBe(1);
        expect(state.takeAfterCommitCallbacks(state.captureAfterCommitCallbacks())).toEqual([notify]);
    }));
});

describe("UnitOfWorkState.end()", () => {
    test("reports with the outcome first, then drops the tracked objects, the staged writes and the waiting callbacks, and is ended", inTestRequestScope(() => {
        const reporter = new RecordingScopeEndReporter();
        const state = stateOf(new PersistenceRegistry(), reporter);
        const loadedNote = load(state, noteRows, { id: 1, body: "first" });

        state.stage(loadedNote, noteRows);
        state.queueAfterCommit(() => undefined, null);
        state.end({ outcome: "completed" });

        expect(reporter.takenReports).toEqual([{ outcome: { outcome: "completed" }, trackedObjectCount: 1, stagedWriteCount: 1 }]);
        expect(state.identityMap.size).toBe(0);
        expect(state.stagedSet.size).toBe(0);
        expect(state.takeAfterCommitCallbacks(state.captureAfterCommitCallbacks())).toEqual([]);
        expect(state.isEnded).toBe(true);
    }));

    test("drops everything and is ended even when the report throws, and lets the report's failure through", inTestRequestScope(() => {
        const reporter = new FailingScopeEndReporter();
        const state = stateOf(new PersistenceRegistry(), reporter);
        const loadedNote = load(state, noteRows, { id: 1, body: "first" });

        state.stage(loadedNote, noteRows);

        const thrown = FailureCapture.thrown(() => state.end({ outcome: "completed" }), Error);

        expect(thrown).toBe(reporter.failure);
        expect(state.identityMap.size).toBe(0);
        expect(state.stagedSet.size).toBe(0);
        expect(state.isEnded).toBe(true);
    }));
});

describe("UnitOfWorkState classification: what staging and removal may write", () => {
    test("classify() hands back the entry this scope holds for a tracked object, and 'new' for an object it has never seen", inTestRequestScope(() => {
        const registry = new PersistenceRegistry();
        const state = stateOf(registry);
        const loadedNote = load(state, noteRows, { id: 1, body: "first" });

        expect(state.classify(loadedNote, noteRows)).toEqual({ persistence: "tracked", entry: registry.entryFor(loadedNote)! });
        expect(state.classify(state.own({ body: "unsaved" }, null), noteRows)).toEqual({ persistence: "new" });
    }));

    test.each([...CLASSIFYING_VERBS])("%s() of a plain object is refused as not-request-owned, naming its table, and stages nothing", inTestRequestScope((verb) => {
        const state = stateOf();

        const refusal = FailureCapture.thrown(() => callVerb(state, verb, { id: 5, body: "a literal" }, noteRows), UntrackedRowError);

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["not-request-owned", "notes", null]);
        expect(refusal.message).toContain("it is a plain object, which no repository handed out in this request");
        expect(state.stagedSet.size).toBe(0);
    }));

    test("an entity built outside any request is refused as not-request-owned, naming its class", inTestRequestScope(() => {
        const state = stateOf();

        const refusal = FailureCapture.thrown(() => state.stage(new Note(1, "built outside"), noteEntities), UntrackedRowError);

        expect([refusal.reason, refusal.entityName]).toEqual(["not-request-owned", "Note"]);
        expect(state.stagedSet.size).toBe(0);
    }));

    test.each([...CLASSIFYING_VERBS])("%s() of a row another unit of work loaded is refused with CrossRequestEntityError, naming its table, and stages nothing", inTestRequestScope((verb) => {
        const registry = new PersistenceRegistry();
        const loadingRequest = stateOf(registry);
        const otherRequest = stateOf(registry);
        const loadedNote = load(loadingRequest, noteRows, { id: 1, body: "first" });

        const refusal = FailureCapture.thrown(() => callVerb(otherRequest, verb, loadedNote, noteRows), CrossRequestEntityError);

        expect(refusal.tableName).toBe("notes");
        expect(refusal.entityName).toBeNull();
        expect(refusal.message).toContain("a row of table 'notes' that another unit of work tracks");
        expect(otherRequest.stagedSet.size).toBe(0);
        expect(loadingRequest.stagedSet.size).toBe(0);
    }));

    test("unstage() of a row another unit of work loaded and staged is refused with CrossRequestEntityError, and that unit of work's staged write stays", inTestRequestScope(() => {
        const registry = new PersistenceRegistry();
        const loadingRequest = stateOf(registry);
        const otherRequest = stateOf(registry);
        const loadedNote = load(loadingRequest, noteRows, { id: 1, body: "first" });

        loadingRequest.stage(loadedNote, noteRows);

        const refusal = FailureCapture.thrown(() => otherRequest.unstage(loadedNote), CrossRequestEntityError);

        expect(refusal.tableName).toBe("notes");
        expect(refusal.message).toContain("cannot use a row of table 'notes' that another unit of work tracks");
        expect(loadingRequest.stagedSet.size).toBe(1);
    }));

    test("unstage() of a new object, or of one this request tracks, takes it out of the next commit, as before", inTestRequestScope(() => {
        const state = stateOf();
        const loadedNote = load(state, noteRows, { id: 1, body: "first" });
        const newNote = state.own({ body: "unsaved" }, null);

        state.stage(loadedNote, noteRows);
        state.stage(newNote, noteRows);
        state.unstage(loadedNote);
        state.unstage(newNote);

        expect(state.stagedSet.size).toBe(0);
    }));

    test("an entity another unit of work loaded is refused naming its class, read from its displayName", inTestRequestScope(() => {
        const registry = new PersistenceRegistry();
        const loadingRequest = stateOf(registry);
        const otherRequest = stateOf(registry);
        const loadedNote = load(loadingRequest, noteEntities, { id: 1, body: "first" }, () => new Note(1, "first"));

        const refusal = FailureCapture.thrown(() => otherRequest.stage(loadedNote, noteEntities), CrossRequestEntityError);

        expect(refusal.entityName).toBe("Note");
        expect(refusal.message).toContain("an entity of class 'Note' (table 'notes')");
    }));

    test.each([...CLASSIFYING_VERBS])("%s() of a row this request tracks through another table is refused as other-table, naming the table asked for and the row's own", inTestRequestScope((verb) => {
        const state = stateOf();
        const loadedNote = load(state, noteRows, { id: 1, body: "first" });

        const refusal = FailureCapture.thrown(() => callVerb(state, verb, loadedNote, labelRows), UntrackedRowError);

        expect([refusal.reason, refusal.tableName, refusal.otherTableName, refusal.entityName]).toEqual(["other-table", "labels", "notes", null]);
        expect(refusal.message).toContain("The unit of work cannot take a row of table 'notes' through a repository of table 'labels'");
        expect(state.stagedSet.size).toBe(0);
    }));

    test.each([...CLASSIFYING_VERBS])("%s() of an entity this request tracks, asked for through another table's rows, is refused as other-table, naming the entity's class from its own mapping", inTestRequestScope((verb) => {
        const state = stateOf();
        const loadedNote = load(state, noteEntities, { id: 1, body: "first" }, () => new Note(1, "first"));

        const refusal = FailureCapture.thrown(() => callVerb(state, verb, loadedNote, labelRows), UntrackedRowError);

        expect([refusal.reason, refusal.tableName, refusal.otherTableName, refusal.entityName]).toEqual(["other-table", "labels", "notes", "Note"]);
        expect(refusal.message).toContain("cannot take an entity of class 'Note' (table 'notes') through a repository of table 'labels'");
    }));

    test.each([...CLASSIFYING_VERBS])("%s() of a row this request tracks as a row, asked for through an entity mapping over the same table, is refused as tracked-elsewhere", inTestRequestScope((verb) => {
        const state = stateOf();
        const loadedNote = load(state, noteRows, { id: 1, body: "first" });

        const refusal = FailureCapture.thrown(() => callVerb(state, verb, loadedNote, noteEntities), UntrackedRowError);

        expect([refusal.reason, refusal.tableName, refusal.otherTableName, refusal.entityName]).toEqual(["tracked-elsewhere", "notes", null, null]);
        expect(refusal.message).toContain(
            "The unit of work cannot take a row of table 'notes' through this repository: this request already holds the " +
            "object through another repository of the same table"
        );
        expect(state.stagedSet.size).toBe(0);
    }));

    test.each([...CLASSIFYING_VERBS])("%s() of an entity this request tracks, asked for through the rows of the same table, is refused as tracked-elsewhere, named by its class", inTestRequestScope((verb) => {
        const state = stateOf();
        const loadedNote = load(state, noteEntities, { id: 1, body: "first" }, () => new Note(1, "first"));

        const refusal = FailureCapture.thrown(() => callVerb(state, verb, loadedNote, noteRows), UntrackedRowError);

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["tracked-elsewhere", "notes", "Note"]);
        expect(refusal.message).toContain("The unit of work cannot take an entity of class 'Note' (table 'notes') through this repository");
    }));

    test.each([...CLASSIFYING_VERBS])("%s() of a new object already staged through another table is refused as other-table, and its staged save stays as it was", inTestRequestScope((verb) => {
        const state = stateOf();
        const unsavedNote = state.own({ body: "unsaved" }, null);

        state.stage(unsavedNote, noteRows);

        const refusal = FailureCapture.thrown(() => callVerb(state, verb, unsavedNote, labelRows), UntrackedRowError);

        expect([refusal.reason, refusal.tableName, refusal.otherTableName]).toEqual(["other-table", "labels", "notes"]);
        expect(state.stagedSet.operationFor(unsavedNote)).toBe("save");
        expect(state.stagedSet.bindingFor(unsavedNote)).toBe(noteRows);
    }));

    test.each([...CLASSIFYING_VERBS])("%s() of a new object already staged as a row, asked for through an entity mapping over the same table, is refused as tracked-elsewhere", inTestRequestScope((verb) => {
        const state = stateOf();
        const unsavedNote = state.own({ body: "unsaved" }, null);

        state.stage(unsavedNote, noteRows);

        const refusal = FailureCapture.thrown(() => callVerb(state, verb, unsavedNote, noteEntities), UntrackedRowError);

        expect([refusal.reason, refusal.tableName, refusal.otherTableName]).toEqual(["tracked-elsewhere", "notes", null]);
        expect(state.stagedSet.bindingFor(unsavedNote)).toBe(noteRows);
    }));

    test.each([...CLASSIFYING_VERBS])("%s() of an untracked object holding a key the database generates is refused as carries-generated-key, and stages nothing", inTestRequestScope((verb) => {
        const state = stateOf();
        const copiedAccount = state.own({ id: 5, email: "copied@example.test" }, null);

        const refusal = FailureCapture.thrown(() => callVerb(state, verb, copiedAccount, accountRows), UntrackedRowError);

        expect(refusal.reason).toBe("carries-generated-key");
        expect(refusal.tableName).toBe("accounts");
        expect(refusal.entityName).toBeNull();
        expect(refusal.message).toContain("carries a database-generated key but was not loaded by this request");
        expect(state.stagedSet.size).toBe(0);
    }));

    test("an untracked object is staged as new when its key is one the database fills only when none is given, or when it holds no key yet", inTestRequestScope(() => {
        const state = stateOf();
        const noteWithChosenKey = state.own({ id: 5, body: "chosen key" }, null);
        const accountWithoutKey = state.own({ email: "new@example.test" }, null);

        state.stage(noteWithChosenKey, noteRows);
        state.stage(accountWithoutKey, accountRows);

        expect(state.stagedSet.operationFor(noteWithChosenKey)).toBe("save");
        expect(state.stagedSet.operationFor(accountWithoutKey)).toBe("save");
        expect(state.classify(noteWithChosenKey, noteRows).persistence).toBe("new");
        expect(state.classify(accountWithoutKey, accountRows).persistence).toBe("new");
    }));
});

describe("UnitOfWorkState: a row make() made belongs to the table it was made for", () => {
    test("ownNewRow() hands the row back owned, and staging it through any binding over its own table as a row classifies it as new", inTestRequestScope(() => {
        const state = stateOf();
        const newNote = state.ownNewRow({ body: "made" }, notes.$definition);
        const secondNoteRows: PersistenceBinding = { ...noteRows };

        expect(state.classify(newNote, noteRows)).toEqual({ persistence: "new" });
        expect(state.classify(newNote, secondNoteRows)).toEqual({ persistence: "new" });
    }));

    test.each([...CLASSIFYING_VERBS])("%s() of a new row made for another table is refused as other-table, naming both tables, and stages nothing", inTestRequestScope((verb) => {
        const state = stateOf();
        const newNote = state.ownNewRow({ body: "made" }, notes.$definition);

        const refusal = FailureCapture.thrown(() => callVerb(state, verb, newNote, labelRows), UntrackedRowError);

        expect([refusal.reason, refusal.tableName, refusal.otherTableName, refusal.entityName]).toEqual(["other-table", "labels", "notes", null]);
        expect(refusal.message).toContain("The unit of work cannot take a row of table 'notes' through a repository of table 'labels'");
        expect(state.stagedSet.size).toBe(0);
    }));

    test.each([...CLASSIFYING_VERBS])("%s() of a new row made for its table, asked for through an entity mapping over that table, is refused as tracked-elsewhere before the mapping reads it", inTestRequestScope((verb) => {
        const state = stateOf();
        const newAccount = state.ownNewRow({ email: "made@example.test" }, accounts.$definition);
        const readsOfTheRow: string[] = [];

        // The database generates the accounts key, so classifying a new
        // object reads its key through the mapping — an aggregate's
        // toRow(), which a row does not satisfy.
        const accountEntities: PersistenceBinding = {
            ...accountRows,
            mapping: NoteEntityMapping,
            readKey: function(persistedObject: object)
            {
                readsOfTheRow.push("readKey");

                return accountRows.readKey(persistedObject);
            },
        };

        const refusal = FailureCapture.thrown(() => callVerb(state, verb, newAccount, accountEntities), UntrackedRowError);

        expect([refusal.reason, refusal.tableName, refusal.otherTableName]).toEqual(["tracked-elsewhere", "accounts", null]);
        expect(readsOfTheRow).toEqual([]);
        expect(state.stagedSet.size).toBe(0);
    }));

    test("a new row another unit of work of the request made is placed for this one too: its table is read from the scope that owns it", inTestRequestScope(() => {
        const registry = new PersistenceRegistry();
        const commandScope = stateOf(registry);
        const callerScope = stateOf(registry);
        const madeByCommand = commandScope.ownNewRow({ body: "made in the command" }, notes.$definition);

        const refusal = FailureCapture.thrown(() => callerScope.stage(madeByCommand, labelRows), UntrackedRowError);

        expect([refusal.reason, refusal.otherTableName]).toEqual(["other-table", "notes"]);
        expect(callerScope.classify(madeByCommand, noteRows)).toEqual({ persistence: "new" });
    }));

    test("an object own() owned, not made by make(), has no place until it is staged, so the first binding to stage it may", inTestRequestScope(() => {
        const state = stateOf();
        const ownedNote = state.own({ body: "owned" }, null);

        expect(state.classify(ownedNote, labelRows)).toEqual({ persistence: "new" });
    }));

    test("a call that reads what was recorded refuses a new row made for another table as other-table, and one made for its own table as not-tracked", inTestRequestScope(() => {
        const state = stateOf();
        const newNote = state.ownNewRow({ body: "made" }, notes.$definition);

        const otherTableRefusal = FailureCapture.thrown(() => state.requireTrackedEntry(newNote, labelRows), UntrackedRowError);
        const ownTableRefusal = FailureCapture.thrown(() => state.requireTrackedEntry(newNote, noteRows), UntrackedRowError);

        expect([otherTableRefusal.reason, otherTableRefusal.tableName, otherTableRefusal.otherTableName]).toEqual(["other-table", "labels", "notes"]);
        expect([ownTableRefusal.reason, ownTableRefusal.tableName, ownTableRefusal.otherTableName]).toEqual(["not-tracked", "notes", null]);
    }));
});

describe("UnitOfWorkState.requireRowOf(): what persisted() may hand back typed as a row of its table", () => {
    test("a row recorded as a row of the table passes, whichever binding over the table recorded it", inTestRequestScope(() => {
        const registry = new PersistenceRegistry();
        const state = stateOf(registry);
        const loadedNote = load(state, { ...noteRows }, { id: 1, body: "first" });

        expect(() => UnitOfWorkState.requireRowOf(loadedNote, registry.recordFor(loadedNote), notes.$definition, state)).not.toThrow();
    }));

    test("a row recorded under another table is refused as other-table, naming the table asked for and the row's own", inTestRequestScope(() => {
        const registry = new PersistenceRegistry();
        const state = stateOf(registry);
        const loadedNote = load(state, noteRows, { id: 1, body: "first" });

        const refusal = FailureCapture.thrown(() => UnitOfWorkState.requireRowOf(loadedNote, registry.recordFor(loadedNote), labels.$definition, state), UntrackedRowError);

        expect([refusal.reason, refusal.tableName, refusal.otherTableName, refusal.entityName]).toEqual(["other-table", "labels", "notes", null]);
    }));

    test("an entity recorded under another table is refused as other-table, named by its class", inTestRequestScope(() => {
        const registry = new PersistenceRegistry();
        const state = stateOf(registry);
        const loadedNote = load(state, noteEntities, { id: 1, body: "first" }, () => new Note(1, "first"));

        const refusal = FailureCapture.thrown(() => UnitOfWorkState.requireRowOf(loadedNote, registry.recordFor(loadedNote), labels.$definition, state), UntrackedRowError);

        expect([refusal.reason, refusal.otherTableName, refusal.entityName]).toEqual(["other-table", "notes", "Note"]);
    }));

    test("an entity recorded under the table, as an aggregate repository's root, is refused as tracked-elsewhere: an entity is no row", inTestRequestScope(() => {
        const registry = new PersistenceRegistry();
        const state = stateOf(registry);
        const loadedNote = load(state, noteEntities, { id: 1, body: "first" }, () => new Note(1, "first"));

        const refusal = FailureCapture.thrown(() => UnitOfWorkState.requireRowOf(loadedNote, registry.recordFor(loadedNote), notes.$definition, state), UntrackedRowError);

        expect([refusal.reason, refusal.tableName, refusal.otherTableName]).toEqual(["tracked-elsewhere", "notes", null]);
    }));

    test("an untracked new row made for another table is refused as other-table; one made for the table passes, for persisted() to refuse as not persisted", inTestRequestScope(() => {
        const state = stateOf();
        const newNote = state.ownNewRow({ body: "made" }, notes.$definition);

        const refusal = FailureCapture.thrown(() => UnitOfWorkState.requireRowOf(newNote, null, labels.$definition, state), UntrackedRowError);

        expect([refusal.reason, refusal.otherTableName]).toEqual(["other-table", "notes"]);
        expect(() => UnitOfWorkState.requireRowOf(newNote, null, notes.$definition, state)).not.toThrow();
    }));

    test("an object the unit of work places nowhere — owned but not made, or plain — passes", inTestRequestScope(() => {
        const state = stateOf();

        expect(() => UnitOfWorkState.requireRowOf(state.own({ body: "owned" }, null), null, labels.$definition, state)).not.toThrow();
        expect(() => UnitOfWorkState.requireRowOf({ body: "plain" }, null, labels.$definition, state)).not.toThrow();
    }));
});

describe("UnitOfWorkState: an object whose row a commit of the scope deleted", () => {
    test.each([...CLASSIFYING_VERBS])("%s() of one holding a key the database generates is refused as deleted-by-commit, naming its table, and stages nothing", inTestRequestScope((verb) => {
        const state = stateOf();
        const deletedAccount = state.own({ id: 5, email: "deleted@example.test" }, null);

        state.recordDeletedByCommit(deletedAccount, accountRows);

        const refusal = FailureCapture.thrown(() => callVerb(state, verb, deletedAccount, accountRows), UntrackedRowError);

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["deleted-by-commit", "accounts", null]);
        expect(refusal.message).toContain("The unit of work no longer holds a row of table 'accounts': a commit of this request deleted its stored row");
        expect(refusal.message).toContain("a key the database generated cannot be inserted again");
        expect(state.stagedSet.size).toBe(0);
    }));

    test("one holding a key the application assigns is new again, so staging it stages its insert", inTestRequestScope(() => {
        const state = stateOf();
        const deletedNote = state.own({ id: 5, body: "deleted" }, null);

        state.recordDeletedByCommit(deletedNote, noteRows);
        state.stage(deletedNote, noteRows);

        expect(state.classify(deletedNote, noteRows).persistence).toBe("new");
        expect(state.stagedSet.operationFor(deletedNote)).toBe("save");
    }));

    test("a call that reads what was recorded refuses it as deleted-by-commit whatever its table's key, where an object never tracked is not-tracked", inTestRequestScope(() => {
        const state = stateOf();
        const deletedNote = { id: 5, body: "deleted" };
        const deletedAccount = { id: 6, email: "deleted@example.test" };

        state.recordDeletedByCommit(deletedNote, noteRows);
        state.recordDeletedByCommit(deletedAccount, accountRows);

        expect(FailureCapture.thrown(() => state.requireTrackedEntry(deletedNote, noteRows), UntrackedRowError).reason).toBe("deleted-by-commit");
        expect(FailureCapture.thrown(() => state.requireTrackedEntry(deletedAccount, accountRows), UntrackedRowError).reason).toBe("deleted-by-commit");
        expect(FailureCapture.thrown(() => state.requireTrackedEntry({ id: 7, body: "never tracked" }, noteRows), UntrackedRowError).reason).toBe("not-tracked");
    }));

    test("a withdrawn record leaves an untracked object like any other: carries-generated-key at staging, not-tracked when read", inTestRequestScope(() => {
        const state = stateOf();
        const account = state.own({ id: 5, email: "put-back@example.test" }, null);

        state.recordDeletedByCommit(account, accountRows);
        state.withdrawDeletedByCommit(account);

        expect(state.wasDeletedByCommit(account)).toBe(false);
        expect(FailureCapture.thrown(() => state.stage(account, accountRows), UntrackedRowError).reason).toBe("carries-generated-key");
        expect(FailureCapture.thrown(() => state.requireTrackedEntry(account, accountRows), UntrackedRowError).reason).toBe("not-tracked");
    }));

    test("the record is read only for an object the unit of work does not track: a tracked one is classified, and read, as tracked", inTestRequestScope(() => {
        const state = stateOf();
        const loadedAccount = load(state, accountRows, { id: 5, email: "loaded@example.test" });

        state.recordDeletedByCommit(loadedAccount, accountRows);

        expect(state.classify(loadedAccount, accountRows).persistence).toBe("tracked");
        expect(state.requireTrackedEntry(loadedAccount, accountRows).trackedObject).toBe(loadedAccount);
    }));

    test("clear() keeps the record, since the rows stay deleted", inTestRequestScope(() => {
        const state = stateOf();
        const deletedAccount = state.own({ id: 5, email: "deleted@example.test" }, null);

        state.recordDeletedByCommit(deletedAccount, accountRows);
        state.clear();

        expect(state.wasDeletedByCommit(deletedAccount)).toBe(true);
        expect(FailureCapture.thrown(() => state.stage(deletedAccount, accountRows), UntrackedRowError).reason).toBe("deleted-by-commit");
    }));
});

describe("UnitOfWorkState: a row a commit deleted keeps the place it was deleted from", () => {
    test.each([...CLASSIFYING_VERBS])("%s() of one through another table is refused as other-table, naming both tables, before the key check", inTestRequestScope((verb) => {
        const state = stateOf();
        const deletedNote = state.own({ id: 5, body: "deleted" }, null);

        state.recordDeletedByCommit(deletedNote, noteRows);

        const refusal = FailureCapture.thrown(() => callVerb(state, verb, deletedNote, labelRows), UntrackedRowError);

        expect([refusal.reason, refusal.tableName, refusal.otherTableName]).toEqual(["other-table", "labels", "notes"]);
        expect(state.stagedSet.size).toBe(0);
    }));

    test("one through another mapping of its table is refused as tracked-elsewhere, named by the mapping it was deleted from", inTestRequestScope(() => {
        const state = stateOf();
        const deletedNote = state.own(new Note(5, "deleted"), "Note");

        state.recordDeletedByCommit(deletedNote, noteEntities);

        const refusal = FailureCapture.thrown(() => state.stage(deletedNote, noteRows), UntrackedRowError);

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["tracked-elsewhere", "notes", "Note"]);
    }));

    test("a call that reads what was recorded refuses one through another table as other-table, and through its own as deleted-by-commit", inTestRequestScope(() => {
        const state = stateOf();
        const deletedNote = state.own({ id: 5, body: "deleted" }, null);

        state.recordDeletedByCommit(deletedNote, noteRows);

        const otherTableRefusal = FailureCapture.thrown(() => state.requireTrackedEntry(deletedNote, labelRows), UntrackedRowError);
        const ownTableRefusal = FailureCapture.thrown(() => state.requireTrackedEntry(deletedNote, noteRows), UntrackedRowError);

        expect([otherTableRefusal.reason, otherTableRefusal.tableName, otherTableRefusal.otherTableName]).toEqual(["other-table", "labels", "notes"]);
        expect([ownTableRefusal.reason, ownTableRefusal.tableName]).toEqual(["deleted-by-commit", "notes"]);
    }));

    test("requireRowOf() refuses one through another table in the scope that deleted it, and outside any scope knows of no deletion", inTestRequestScope(() => {
        const state = stateOf();
        const deletedNote = state.own({ id: 5, body: "deleted" }, null);

        state.recordDeletedByCommit(deletedNote, noteRows);

        const refusal = FailureCapture.thrown(() => UnitOfWorkState.requireRowOf(deletedNote, null, labels.$definition, state), UntrackedRowError);

        expect([refusal.reason, refusal.tableName, refusal.otherTableName]).toEqual(["other-table", "labels", "notes"]);
        expect(() => UnitOfWorkState.requireRowOf(deletedNote, null, notes.$definition, state)).not.toThrow();
        expect(() => UnitOfWorkState.requireRowOf(deletedNote, null, labels.$definition, null)).not.toThrow();
    }));

    test("the place is withdrawn with the record, so a withdrawn object is placed nowhere again", inTestRequestScope(() => {
        const state = stateOf();
        const note = state.own({ id: 5, body: "put back" }, null);

        state.recordDeletedByCommit(note, noteRows);
        state.withdrawDeletedByCommit(note);

        expect(state.placeDeletedByCommit(note)).toBeNull();
        expect(state.classify(note, labelRows).persistence).toBe("new");
    }));
});

describe("UnitOfWorkState: what an object staged and not yet tracked is placed as", () => {
    test("a call that reads what was recorded refuses one staged through another table as other-table, and one staged through its own as not-tracked", inTestRequestScope(() => {
        const state = stateOf();
        const unsavedNote = state.own({ body: "unsaved" }, null);

        state.stage(unsavedNote, noteRows);

        const otherTableRefusal = FailureCapture.thrown(() => state.requireTrackedEntry(unsavedNote, labelRows), UntrackedRowError);
        const ownTableRefusal = FailureCapture.thrown(() => state.requireTrackedEntry(unsavedNote, noteRows), UntrackedRowError);

        expect([otherTableRefusal.reason, otherTableRefusal.tableName, otherTableRefusal.otherTableName]).toEqual(["other-table", "labels", "notes"]);
        expect([ownTableRefusal.reason, ownTableRefusal.tableName]).toEqual(["not-tracked", "notes"]);
    }));

    test("requireRowOf() refuses one staged through another table in the scope that staged it, and outside any scope passes it", inTestRequestScope(() => {
        const state = stateOf();
        const unsavedNote = state.own({ body: "unsaved" }, null);

        state.stage(unsavedNote, noteRows);

        const refusal = FailureCapture.thrown(() => UnitOfWorkState.requireRowOf(unsavedNote, null, labels.$definition, state), UntrackedRowError);

        expect([refusal.reason, refusal.otherTableName]).toEqual(["other-table", "notes"]);
        expect(() => UnitOfWorkState.requireRowOf(unsavedNote, null, notes.$definition, state)).not.toThrow();
        expect(() => UnitOfWorkState.requireRowOf(unsavedNote, null, labels.$definition, null)).not.toThrow();
    }));

    test("an entity staged through its mapping is refused by requireRowOf() as tracked-elsewhere, named by its class", inTestRequestScope(() => {
        const state = stateOf();
        const unsavedNote = state.own(new Note(0, "unsaved"), "Note");

        state.stage(unsavedNote, { ...noteEntities, keyIsDatabaseGenerated: false });

        const refusal = FailureCapture.thrown(() => UnitOfWorkState.requireRowOf(unsavedNote, null, notes.$definition, state), UntrackedRowError);

        expect([refusal.reason, refusal.tableName, refusal.entityName]).toEqual(["tracked-elsewhere", "notes", "Note"]);
    }));
});

describe("UnitOfWorkState: a value read off an owned object is no row or entity of its own", () => {
    /** A row this scope tracks, holding a document, and the document as read off it: a value it owns. */
    function documentReadOffALoadedRow(state: UnitOfWorkState): object
    {
        const loadedNote = load(state, noteRows, { id: 1, body: "first" }, () => ({ id: 1, body: "first", meta: { tag: "kept" } }));

        return (loadedNote as { readonly meta: object }).meta;
    }

    test.each([...CLASSIFYING_VERBS])("%s() of one is refused as value-of-another-object, through any table, and stages nothing", inTestRequestScope((verb) => {
        const state = stateOf();
        const readDocument = documentReadOffALoadedRow(state);

        const otherTableRefusal = FailureCapture.thrown(() => callVerb(state, verb, readDocument, labelRows), UntrackedRowError);
        const ownTableRefusal = FailureCapture.thrown(() => callVerb(state, verb, readDocument, noteRows), UntrackedRowError);

        expect([otherTableRefusal.reason, otherTableRefusal.tableName, otherTableRefusal.entityName]).toEqual(["value-of-another-object", "labels", null]);
        expect([ownTableRefusal.reason, ownTableRefusal.tableName]).toEqual(["value-of-another-object", "notes"]);
        expect(state.stagedSet.size).toBe(0);
    }));

    test("a call that reads what was recorded, and requireRowOf(), refuse one the same way, in a scope or outside one", inTestRequestScope(() => {
        const state = stateOf();
        const readDocument = documentReadOffALoadedRow(state);

        const recordedRefusal = FailureCapture.thrown(() => state.requireTrackedEntry(readDocument, labelRows), UntrackedRowError);
        const rowRefusal = FailureCapture.thrown(() => UnitOfWorkState.requireRowOf(readDocument, null, labels.$definition, state), UntrackedRowError);
        const framelessRowRefusal = FailureCapture.thrown(() => UnitOfWorkState.requireRowOf(readDocument, null, labels.$definition, null), UntrackedRowError);

        expect([recordedRefusal.reason, rowRefusal.reason, framelessRowRefusal.reason]).toEqual(["value-of-another-object", "value-of-another-object", "value-of-another-object"]);
    }));

    test("an object own() owned, a row make() made and a plain object are no values: none is refused as one", inTestRequestScope(() => {
        const state = stateOf();

        expect(state.classify(state.own({ body: "owned" }, null), noteRows).persistence).toBe("new");
        expect(state.classify(state.ownNewRow({ body: "made" }, notes.$definition), noteRows).persistence).toBe("new");
        expect(FailureCapture.thrown(() => state.classify({ body: "plain" }, noteRows), UntrackedRowError).reason).toBe("not-request-owned");
    }));
});

describe("UnitOfWorkState.unstage()", () => {
    test("takes an object out of the next commit and leaves it tracked, and unstaging an object never staged does nothing", inTestRequestScope(() => {
        const registry = new PersistenceRegistry();
        const state = stateOf(registry);
        const loadedNote = load(state, noteRows, { id: 1, body: "first" });

        state.stage(loadedNote, noteRows);
        state.unstage(loadedNote);
        state.unstage({ body: "never staged" });

        expect(state.stagedSet.size).toBe(0);
        expect(state.identityMap.findEntry(noteRows, PrimaryKeyMatcher.normaliseCell(1))?.trackedObject).toBe(loadedNote);
        expect(state.classify(loadedNote, noteRows).persistence).toBe("tracked");
    }));
});

describe("UnitOfWorkState.discard() and clear()", () => {
    test("discard() drops the staged writes and the waiting callbacks, and leaves every object tracked with the changes made to it", inTestRequestScope(() => {
        const state = stateOf();
        const loadedNote = load(state, noteRows, { id: 1, body: "first" }) as { body: string };

        loadedNote.body = "edited";
        state.stage(loadedNote, noteRows);
        state.queueAfterCommit(() => undefined, null);
        state.discard();

        expect(state.stagedSet.size).toBe(0);
        expect(state.takeAfterCommitCallbacks(state.captureAfterCommitCallbacks())).toEqual([]);
        expect(state.identityMap.findEntry(noteRows, PrimaryKeyMatcher.normaliseCell(1))?.trackedObject).toBe(loadedNote);
        expect(loadedNote.body).toBe("edited");
        expect(state.classify(loadedNote, noteRows).persistence).toBe("tracked");
    }));

    test.each([
        [1, "1 staged write has not been committed"],
        [2, "2 staged writes have not been committed"],
    ] as const)("clear() with %d staged is refused with StagedWritesPendingError naming the count, and drops nothing", inTestRequestScope((stagedCount, countPhrase) => {
        const state = stateOf();
        const loadedNotes = [load(state, noteRows, { id: 1, body: "first" }), load(state, noteRows, { id: 2, body: "second" })];

        for (const loadedNote of loadedNotes.slice(0, stagedCount))
        {
            state.stage(loadedNote, noteRows);
        }

        const refusal = FailureCapture.thrown(() => state.clear(), StagedWritesPendingError);

        expect(refusal.stagedWriteCount).toBe(stagedCount);
        expect(refusal.message).toContain(countPhrase);
        expect(refusal.message).toContain("the staged set holds the objects they belong to until a commit writes them, so clearing would let none of them go");
        expect(refusal.message).toContain("Call commit() or discard() first.");
        expect(state.identityMap.size).toBe(2);
        expect(state.stagedSet.size).toBe(stagedCount);
    }));

    test("clear() with nothing staged drops the identity map, so the next read of a row builds a new object", inTestRequestScope(() => {
        const state = stateOf();
        const loadedNote = load(state, noteRows, { id: 1, body: "first" });

        state.clear();

        expect(state.identityMap.size).toBe(0);
        expect(load(state, noteRows, { id: 1, body: "first" })).not.toBe(loadedNote);
        expect(state.identityMap.size).toBe(1);
    }));

    test("an object kept across clear() keeps its record: it is classified as tracked, staging it stages its save, and what was recorded for it can still be read", inTestRequestScope(() => {
        const state = stateOf();
        const keptNote = load(state, noteRows, { id: 1, body: "first" }) as { body: string };

        state.clear();
        keptNote.body = "edited after clear()";
        state.stage(keptNote, noteRows);

        expect(state.classify(keptNote, noteRows).persistence).toBe("tracked");
        expect(state.stagedSet.operationFor(keptNote)).toBe("save");
        expect(state.requireTrackedEntry(keptNote, noteRows).record.snapshot).toEqual({ id: 1, body: "first" });
        expect(state.identityMap.size).toBe(0);
    }));
});
