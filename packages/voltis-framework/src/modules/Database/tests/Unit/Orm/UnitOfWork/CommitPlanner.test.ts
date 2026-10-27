import { describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { CommitSpansConnectionsError } from "@voltis/modules/Database/Errors/CommitSpansConnectionsError";
import { UntrackedRowError } from "@voltis/modules/Database/Errors/UntrackedRowError";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { CommitPlanner } from "@voltis/modules/Database/Orm/UnitOfWork/CommitPlanner";
import { PersistenceRegistry } from "@voltis/modules/Database/Orm/UnitOfWork/PersistenceRegistry";
import { ScopeEndReporter } from "@voltis/modules/Database/Orm/UnitOfWork/ScopeEndReporter";
import { UnitOfWorkSettings } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import { WriteOrder } from "@voltis/modules/Database/Orm/UnitOfWork/WriteOrder";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { jsonb } from "@voltis/modules/Database/Schema/Helpers/jsonb";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { inTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { CommitPlan } from "@voltis/modules/Database/Orm/Types/CommitPlan";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { PlannedWrite } from "@voltis/modules/Database/Orm/Types/PlannedWrite";
import type { TableDefinition } from "@voltis/modules/Database/Schema/TableDefinition";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";
import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";

/**
 * How a commit's plan is made from the entries it takes: every object
 * classified again, a tracked one's write shape compared with its
 * snapshot so only changed columns are written and an unchanged object
 * writes nothing, the writes put in their write order, the one
 * connection they go through found, and every value copied when it is
 * planned. Planning does no IO, so each refusal here comes before any
 * SQL; the suites over the engine show the same from outside.
 */

const notes = table("notes", { id: serial().primaryKey(), body: text(), meta: jsonb<{ labels: string[] }>() });
const ledgers = table("ledgers", { id: serial().primaryKey(), entry: text() }, { connection: "analytics" });
const codes = table("codes", { code: text().primaryKey(), label: text() });
const accounts = table("accounts", { id: idPrimaryKey(), email: text() });
const authors = table("authors", { id: serial().primaryKey(), name: text() });
const books = table("books", { id: serial().primaryKey(), authorId: integer().references((): ReferencedColumn => authors.id), title: text() });

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;

    public planningBinding(): PersistenceBinding
    {
        return this.binding;
    }
}

class LedgerRepository extends TableRepository<typeof ledgers>
{
    protected readonly table = ledgers;

    public planningBinding(): PersistenceBinding
    {
        return this.binding;
    }
}

class AccountRepository extends TableRepository<typeof accounts>
{
    protected readonly table = accounts;

    public planningBinding(): PersistenceBinding
    {
        return this.binding;
    }
}

class CodeRepository extends TableRepository<typeof codes>
{
    protected readonly table = codes;

    public planningBinding(): PersistenceBinding
    {
        return this.binding;
    }
}

class AuthorRepository extends TableRepository<typeof authors>
{
    protected readonly table = authors;

    public planningBinding(): PersistenceBinding
    {
        return this.binding;
    }
}

class BookRepository extends TableRepository<typeof books>
{
    protected readonly table = books;

    public planningBinding(): PersistenceBinding
    {
        return this.binding;
    }
}

const noteRows = new NoteRepository().planningBinding();
const ledgerRows = new LedgerRepository().planningBinding();
const codeRows = new CodeRepository().planningBinding();
const accountRows = new AccountRepository().planningBinding();
const authorRows = new AuthorRepository().planningBinding();
const bookRows = new BookRepository().planningBinding();

const settings = UnitOfWorkSettings.fromConfig(undefined, undefined, false);
const COMMIT_TIME = Instant.fromEpochMilliseconds(1_760_000_000_000);

/** One scope's state over its own registry, which a case may reach into to make a record go, as a committed DELETE does. */
function freshScope(): { readonly state: UnitOfWorkState; readonly registry: PersistenceRegistry }
{
    const registry = new PersistenceRegistry();
    const store = new RequestScopedInstanceStore();
    // A store of its own, in the request the test runs as.
    const state = UnitOfWorkState.forStore(store, RequestScope.requireFrame().requestScopedInstanceStore, registry, new ScopeEndReporter(settings), settings);

    return { state: state, registry: registry };
}

/** An object the scope tracks as loaded from `storedRow`, which holds its key. */
function load(state: UnitOfWorkState, binding: PersistenceBinding, storedRow: DatabaseRow): Record<string, unknown>
{
    const key = binding.readKey(storedRow);

    if (key === null)
    {
        throw new Error("A stored row in this suite always holds its key.");
    }

    return state.trackLoaded(binding, key, storedRow, () => ({ ...storedRow })) as Record<string, unknown>;
}

/** A connection namer recording each table it is asked about, answering each table's declared connection or `primary`. */
function recordingConnectionNamer(): { readonly connectionNameOf: (table: TableDefinition) => string; readonly askedTables: string[] }
{
    const askedTables: string[] = [];

    return {
        askedTables: askedTables,
        connectionNameOf: (askedTable: TableDefinition): string =>
        {
            askedTables.push(askedTable.name);

            return askedTable.connection ?? "primary";
        },
    };
}

function planOf(state: UnitOfWorkState, connectionNameOf: (table: TableDefinition) => string = (planned) => planned.connection ?? "primary"): CommitPlan
{
    return new CommitPlanner(new WriteOrder()).plan(state.stagedSet.entries(), state, connectionNameOf, COMMIT_TIME);
}

/** The plan's writes, which a case expects there to be. */
function writesOf(plan: CommitPlan): readonly PlannedWrite[]
{
    if (plan.outcome !== "writes")
    {
        throw new Error("Expected the plan to write.");
    }

    return plan.writes;
}

describe("CommitPlanner.plan()", () => {
    describe("nothing to write", () => {
        test("an empty staged set plans nothing to write, and asks for no connection", inTestRequestScope(() => {
            const { state } = freshScope();
            const namer = recordingConnectionNamer();

            expect(planOf(state, namer.connectionNameOf)).toEqual({ outcome: "nothing-to-write", committedEntries: [] });
            expect(namer.askedTables).toEqual([]);
        }));

        test("a tracked object staged unchanged is taken without a write, so the commit asks for no connection", inTestRequestScope(() => {
            const { state } = freshScope();
            const namer = recordingConnectionNamer();
            const note = load(state, noteRows, { id: 1, body: "As loaded", meta: { labels: [] } });

            state.stage(note, noteRows);

            const plan = planOf(state, namer.connectionNameOf);

            expect(plan.outcome).toBe("nothing-to-write");
            expect(plan.committedEntries.map((entry) => entry.stagedObject)).toEqual([note]);
            expect(namer.askedTables).toEqual([]);
        }));
    });

    describe("what each write holds", () => {
        test("a tracked object's UPDATE holds only the columns that changed, with nothing managed on a table with no options", inTestRequestScope(() => {
            const { state } = freshScope();
            const note = load(state, noteRows, { id: 1, body: "As loaded", meta: { labels: ["draft"] } });

            note["body"] = "Edited";
            state.stage(note, noteRows);

            const [update] = writesOf(planOf(state));

            expect(update?.operation).toBe("update");
            expect(update?.operation === "update" ? [update.changedValues, update.managedValues, update.versioning] : null).toEqual([
                { body: "Edited" },
                {},
                null,
            ]);
        }));

        test("a new object's INSERT holds its write shape, and no key while the database generates it", inTestRequestScope(() => {
            const { state } = freshScope();
            const note = state.own({ body: "New", meta: { labels: [] } }, null);

            state.stage(note, noteRows);

            const [insert] = writesOf(planOf(state));

            expect(insert?.operation === "insert" ? [insert.values, insert.heldKey] : null).toEqual([{ body: "New", meta: { labels: [] } }, null]);
        }));

        test("the plan holds copies: an edit made to the objects after planning changes neither what is written nor what the snapshot starts from", inTestRequestScope(() => {
            const { state } = freshScope();
            const newNote = state.own({ body: "New", meta: { labels: ["draft"] } }, null);
            const loadedNote = load(state, noteRows, { id: 1, body: "As loaded", meta: { labels: ["draft"] } }) as { meta: { labels: string[] } };

            loadedNote.meta.labels.push("edited");
            state.stage(newNote, noteRows);
            state.stage(loadedNote, noteRows);

            const [insert, update] = writesOf(planOf(state));

            newNote.meta.labels.push("after planning");
            loadedNote.meta.labels.push("after planning");

            expect(insert?.operation === "insert" ? [insert.values["meta"], insert.writeShape["meta"]] : null).toEqual([
                { labels: ["draft"] },
                { labels: ["draft"] },
            ]);
            expect(update?.operation === "update" ? [update.changedValues["meta"], update.writeShape["meta"]] : null).toEqual([
                { labels: ["draft", "edited"] },
                { labels: ["draft", "edited"] },
            ]);
        }));

        test("the writes come in their write order, not the order they were staged in", inTestRequestScope(() => {
            const { state } = freshScope();

            state.stage(state.own({ authorId: 1, title: "Staged first" }, null), bookRows);
            state.stage(state.own({ name: "Staged second" }, null), authorRows);

            expect(writesOf(planOf(state)).map((write) => write.binding.table.name)).toEqual(["authors", "books"]);
        }));
    });

    describe("classification at plan time", () => {
        test("each entry is classified again: a new object given a key the database always generates, after it was staged, is refused", inTestRequestScope(() => {
            const { state } = freshScope();
            const account: Record<string, unknown> = state.own({ email: "new@example.test" }, null);

            state.stage(account, accountRows);
            account["id"] = 7;

            const refusal = FailureCapture.thrown(() => planOf(state), UntrackedRowError);

            expect(refusal.reason).toBe("carries-generated-key");
            expect(refusal.tableName).toBe("accounts");
        }));

        test("a serial key is one the caller may give, so a new object given one after it was staged is planned as an INSERT sending it", inTestRequestScope(() => {
            const { state } = freshScope();
            const note: Record<string, unknown> = state.own({ body: "New", meta: { labels: [] } }, null);

            state.stage(note, noteRows);
            note["id"] = 7;

            const [insert] = writesOf(planOf(state));

            expect(insert?.operation === "insert" ? [insert.values["id"], insert.heldKey?.normalised] : null).toEqual([7, "7"]);
        }));

        test.each<[string, (state: UnitOfWorkState, code: object) => void]>([
            ["a removal", (state, code) => state.remove(code, codeRows)],
            ["a hard delete", (state, code) => state.hardDelete(code, codeRows)],
            ["a restore", (state, code) => state.restore(code, codeRows)],
        ])("%s staged for an object whose record went before the commit plans nothing: there is no row left to change", inTestRequestScope((_description: string, stageChange: (state: UnitOfWorkState, code: object) => void) => {
            const { state, registry } = freshScope();
            const code = load(state, codeRows, { code: "A-1", label: "First" });

            stageChange(state, code);
            registry.forget(code);

            const plan = planOf(state);

            expect(plan.outcome).toBe("nothing-to-write");
            expect(plan.committedEntries.map((entry) => entry.stagedObject)).toEqual([code]);
        }));
    });

    describe("the one connection", () => {
        test("writes for tables on two connections are refused, naming each connection once, in the order the writes were planned", inTestRequestScope(() => {
            const { state } = freshScope();

            state.stage(state.own({ entry: "Ledger first" }, null), ledgerRows);
            state.stage(state.own({ body: "Note", meta: { labels: [] } }, null), noteRows);
            state.stage(state.own({ entry: "Ledger again" }, null), ledgerRows);

            const refusal = FailureCapture.thrown(() => planOf(state), CommitSpansConnectionsError);

            expect(refusal.reason).toBe("staged-writes");
            expect(refusal.connectionNames).toEqual(["analytics", "primary"]);
            expect(refusal.message).toContain("commit() found staged writes for more than one connection ('analytics', 'primary')");
        }));

        test("an object staged unchanged on another connection writes nothing, so it does not count, and it is never asked about", inTestRequestScope(() => {
            const { state } = freshScope();
            const namer = recordingConnectionNamer();
            const ledger = load(state, ledgerRows, { id: 1, entry: "As loaded" });

            state.stage(ledger, ledgerRows);
            state.stage(state.own({ body: "Note", meta: { labels: [] } }, null), noteRows);

            const plan = planOf(state, namer.connectionNameOf);

            expect(plan.outcome === "writes" ? plan.connectionName : null).toBe("primary");
            expect(namer.askedTables).toEqual(["notes"]);
        }));
    });
});
