import { afterEach, describe, expect, test } from "bun:test";

import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import { RequestOwnedObjectError } from "#voltis/modules/Database/Errors/RequestOwnedObjectError";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { SeededModelCheck } from "#voltis/modules/Testing/Internal/ModelCheck/SeededModelCheck";
import { runInEndingTestRequestScope, runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { MutableRow } from "#voltis/modules/Database/Orm/Types/MutableRow";
import type { SeededRandom } from "#voltis/modules/Testing/Internal/ModelCheck/SeededRandom";

/**
 * How the unit of work keeps memory in step with a transaction that
 * rolls back. What a commit inside a transaction applies — keys,
 * snapshots, tracking — is undone when a rollback undoes its writes,
 * the newest change first, so an object changed by two commits returns
 * to what it was before either. An undo runs while the request its
 * scope belongs to lives — an in-process command's changes are undone
 * after the command ended — and does nothing once that request has
 * ended. A seeded model check drives random sequences of
 * edits, new objects, commits and nested scopes that release or roll
 * back, one scope at a time as savepoint scopes run, and compares what
 * the unit of work holds with what the database holds afterwards.
 */

const notes = table("notes", { id: idPrimaryKey(), body: text() });

type Note = MutableRow<typeof notes>;

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

const boundDatabases: FakeOrmDatabase[] = [];

/** A fresh fake holding notes 1 to 3, each with the body "v0". */
function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind().hold("notes", [1, 2, 3].map((id) => ({ id: id, body: "v0" })));

    boundDatabases.push(database);

    return database;
}

/** The UPDATE statements a fake has run so far, with their bound values. */
function updatesOf(database: FakeOrmDatabase): readonly (readonly unknown[])[]
{
    return database.statements()
        .filter((statement) => statement.text.startsWith("update "))
        .map((statement) => statement.parameters);
}

/** What the database holds for each object, and the writes a transaction has made but not yet committed, by scope. */
class JournalModel
{
    /** The bodies the database holds for each object, as committed. */
    public readonly stored: Map<Note, string> = new Map();

    /** Each open scope's writes, the transaction's own first: the body each object took, and the objects inserted. */
    private readonly levels: { readonly bodies: Map<Note, string>; readonly inserted: Set<Note> }[] = [];

    /**
     * What is staged and not yet flushed: for each object, the depths of
     * the scopes it was staged in, innermost last — the transaction owns
     * what its work staged, so a scope's rollback drops the entries its
     * work made and puts back the one made before it, if any.
     */
    private readonly staged: Map<Note, number[]> = new Map();

    public get depth(): number
    {
        return this.levels.length;
    }

    public openScope(): void
    {
        this.levels.push({ bodies: new Map(), inserted: new Set() });
    }

    public stage(note: Note): void
    {
        this.staged.set(note, [...(this.staged.get(note) ?? []), this.depth]);
    }

    /** A flush: every staged object's write, of the body it holds now, lands in the innermost scope. */
    public commit(): void
    {
        const level = this.levels.at(-1)!;

        for (const note of this.staged.keys())
        {
            if (this.isKnownToDatabase(note) === false)
            {
                level.inserted.add(note);
            }

            level.bodies.set(note, note.body);
        }

        this.staged.clear();
    }

    /** The innermost scope released: its writes join the scope around it, or the database at the outermost. */
    public releaseScope(): void
    {
        const level = this.levels.pop()!;
        const parentLevel = this.levels.at(-1);

        if (parentLevel === undefined)
        {
            for (const [note, body] of level.bodies)
            {
                this.stored.set(note, body);
            }

            return;
        }

        for (const [note, body] of level.bodies)
        {
            parentLevel.bodies.set(note, body);
        }

        for (const note of level.inserted)
        {
            parentLevel.inserted.add(note);
        }
    }

    /**
     * The innermost scope rolled back: its writes are gone, and so is
     * what its work staged and no commit inside it took — the work of a
     * scope released into it included — while an object staged before
     * the scope stays staged, as it was.
     */
    public rollBackScope(): void
    {
        const rolledBackDepth = this.depth;

        for (const [note, depths] of this.staged)
        {
            const keptDepths = depths.filter((depth) => depth < rolledBackDepth);

            if (keptDepths.length === 0)
            {
                this.staged.delete(note);
            }
            else
            {
                this.staged.set(note, keptDepths);
            }
        }

        this.levels.pop();
    }

    public isKnownToDatabase(note: Note): boolean
    {
        return this.stored.has(note) || this.levels.some((level) => level.inserted.has(note));
    }
}

/**
 * Runs one scope's random steps against the unit of work and the model
 * together: an edit staged, a new object staged, a commit, or a nested
 * scope that releases or rolls back. Scopes run one at a time, as
 * savepoint scopes do.
 */
async function runScopeSteps(
    database: FakeOrmDatabase,
    repository: NoteRepository,
    model: JournalModel,
    objects: Note[],
    random: SeededRandom,
    recordStep: (description: string) => void
): Promise<void>
{
    const stepCount = 2 + random.nextInteger(5);

    for (let step = 0; step < stepCount; step += 1)
    {
        const choice = random.pick(model.depth < 3 ? ["edit", "edit", "create", "commit", "nest"] : ["edit", "edit", "create", "commit"]);

        if (choice === "edit")
        {
            const note = random.pick(objects);
            const body = `v${random.nextInteger(4)}`;

            note.body = body;
            repository.stage(note);
            model.stage(note);
            recordStep(`depth ${model.depth}: edit note #${objects.indexOf(note)} to "${body}" and stage it`);
        }
        else if (choice === "create")
        {
            const note = repository.make({ body: `new ${objects.length}` }) as Note;

            objects.push(note);
            repository.stage(note);
            model.stage(note);
            recordStep(`depth ${model.depth}: make note #${objects.length - 1} and stage it`);
        }
        else if (choice === "commit")
        {
            await database.engine.commit();
            model.commit();
            recordStep(`depth ${model.depth}: commit`);
        }
        else
        {
            const rollsBack = random.nextInteger(2) === 0;

            recordStep(`depth ${model.depth}: open a nested scope that ${rollsBack ? "rolls back" : "releases"}`);
            model.openScope();

            const scopeFailure = new Error("the nested scope rolls back");
            const scopeOutcome = await database.engine.transactional(async () =>
            {
                await runScopeSteps(database, repository, model, objects, random, recordStep);

                if (rollsBack)
                {
                    throw scopeFailure;
                }
            }).then(() => "released", (failure: unknown) =>
            {
                if (failure !== scopeFailure)
                {
                    throw failure;
                }

                return "rolled back";
            });

            if (scopeOutcome === "released")
            {
                model.releaseScope();
            }
            else
            {
                model.rollBackScope();
            }

            recordStep(`depth ${model.depth}: the nested scope ${scopeOutcome}`);
        }
    }
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("the rollback journal", () => {
    test("undoes each change newest first, so an object two commits changed returns to what was loaded, not to what the first commit wrote", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        await runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(1);

            await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                note.body = "v1";
                repository.stage(note);
                await database.engine.commit();

                note.body = "v2";
                repository.stage(note);
                await database.engine.commit();

                throw new Error("the work after both commits fails, so the transaction rolls back");
            }));

            // Back to the snapshot it was loaded with, the body the first
            // commit wrote is a change again.
            note.body = "v1";
            repository.stage(note);
            await database.engine.commit();
        });

        expect(updatesOf(database)).toEqual([["v1", 1], ["v2", 1], ["v1", 1]]);
    });

    test("runs while the request lives: an in-process command's commit inside its caller's transaction, rolled back after the command ended, is undone, so the caller holds no key the database never kept", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();

        const outcome = await runInTestRequestScope(async () =>
        {
            const callerFrame = RequestScope.currentFrame();
            let commandsNote: Note | null = null;
            let heldKeyInsideTheTransaction = false;

            await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                commandsNote = await runInEndingTestRequestScope(async () =>
                {
                    const madeNote = repository.make({ body: "written by an in-process command" });

                    repository.stage(madeNote);
                    await database.engine.commit();

                    return madeNote as Note;
                }, { outcome: "completed" }, { parentFrame: callerFrame });

                heldKeyInsideTheTransaction = Object.hasOwn(commandsNote, "id");

                throw new Error("the caller's work fails after the command ended");
            }));

            // The command belongs to the caller's request, so the caller reads its row.
            const note = commandsNote as unknown as Note;

            return { heldKeyInsideTheTransaction, holdsKey: Object.hasOwn(note, "id"), tracked: database.engine.isTracked(note), body: note.body };
        });

        expect(outcome).toEqual({ heldKeyInsideTheTransaction: true, holdsKey: false, tracked: false, body: "written by an in-process command" });
        expect(database.statements().map((statement) => statement.text).at(-1)).toBe("rollback");
    });

    test("does nothing once its request has ended: a scope that is a request of its own, committing inside a transaction that rolls back after it ended, keeps what it applied", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        let nestedNote: Note | null = null;

        await runInTestRequestScope(async () =>
        {
            await FailureCapture.rejection(async () => await database.engine.transactional(async () =>
            {
                await runInEndingTestRequestScope(async () =>
                {
                    const madeNote = repository.make({ body: "written by a nested scope" });

                    repository.stage(madeNote);
                    await database.engine.commit();
                    nestedNote = madeNote as Note;
                });

                throw new Error("the outer work fails after the nested scope ended");
            }));
        });

        // The nested scope was a request of its own, which ended with it,
        // so no code may read the note an undo would restore, and the undo
        // of its INSERT did nothing: the note stays recorded as stored. The
        // note answers nothing — the record is read through the engine,
        // which reads no property of it.
        expect(nestedNote).not.toBeNull();
        expect(database.engine.isTracked(nestedNote as unknown as object)).toBe(true);
        expect(FailureCapture.thrown(() => (nestedNote as Note | null)?.id, RequestOwnedObjectError).reason).toBe("request-ended");
        expect(database.statements().map((statement) => statement.text).at(-1)).toBe("rollback");
    });
});

describe("the rollback journal, over random sequences of commits in nested scopes", () => {
    test("leaves every object in step with what the database holds once the transaction commits or rolls back", async () => {
        await SeededModelCheck.run(Array.from({ length: 40 }, (_, index) => index + 1), async ({ random, recordStep }) =>
        {
            const database = bindDatabase();
            const repository = new NoteRepository();

            await runInTestRequestScope(async () =>
            {
                const model = new JournalModel();
                const objects: Note[] = [];

                for (const id of [1, 2, 3])
                {
                    const note = await repository.findOrFail(id);

                    objects.push(note);
                    model.stored.set(note, "v0");
                }

                const outerRollsBack = random.nextInteger(2) === 0;
                const outerFailure = new Error("the transaction rolls back");

                recordStep(`open the transaction, which ${outerRollsBack ? "rolls back" : "commits"}`);
                model.openScope();

                await database.engine.transactional(async () =>
                {
                    await runScopeSteps(database, repository, model, objects, random, recordStep);

                    if (outerRollsBack)
                    {
                        throw outerFailure;
                    }
                }).then(() =>
                {
                    model.releaseScope();
                }, (failure: unknown) =>
                {
                    if (failure !== outerFailure)
                    {
                        throw failure;
                    }

                    model.rollBackScope();
                });

                // What is still staged is not what is checked: the
                // snapshots and the tracking are.
                database.engine.discard();

                const storedObjects = objects.filter((note) => model.stored.has(note));
                const unstoredObjects = objects.filter((note) => model.stored.has(note) === false);

                for (const note of unstoredObjects)
                {
                    expect([Object.hasOwn(note, "id"), database.engine.isTracked(note)], `note #${objects.indexOf(note)} was never stored`).toEqual([false, false]);
                }

                for (const note of storedObjects)
                {
                    expect(database.engine.isTracked(note), `note #${objects.indexOf(note)} is stored`).toBe(true);
                    note.body = model.stored.get(note)!;
                    repository.stage(note);
                }

                // An object whose snapshot is in step with the database,
                // set to what the database holds, has nothing to write.
                const statementsBefore = database.statements().length;

                await database.engine.commit();

                expect(database.statements().slice(statementsBefore).map((statement) => statement.text), "objects out of step with the database").toEqual([]);
            });

            await database.release();
        });
    });
});
