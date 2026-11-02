import { afterEach, describe, expect, test } from "bun:test";

import { RequestOwnedObjectError } from "@voltis/modules/Database/Errors/RequestOwnedObjectError";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { MutableRow } from "@voltis/modules/Database/Orm/Types/MutableRow";

/**
 * Request scopes running at once over the same rows keep apart: each
 * holds objects of its own, found again as the same object within it,
 * while another scope's commit changes the row; each commit writes what
 * its own scope staged, and nothing another scope staged or discarded;
 * and an object one scope loaded is refused when another stages it.
 * The scopes interleave, yielding to each other between their reads,
 * edits and commits, and every wait for them is bounded.
 */

const notes = table("notes", { id: idPrimaryKey(), title: text(), body: text() });

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;
}

const SCOPE_COUNT = 50;

/** Long enough for fifty scopes on a loaded machine, short of the runner's own timeout. */
const SETTLE_BOUND_MS = 4_000;

const boundDatabases: FakeOrmDatabase[] = [];

function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind()
        .hold("notes", [
            { id: 1, title: "first", body: "stored" },
            { id: 2, title: "second", body: "stored" },
        ]);

    boundDatabases.push(database);

    return database;
}

/** Lets every other scope run before this one goes on, so the scopes interleave at each step. */
async function yieldToOtherScopes(): Promise<void>
{
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/**
 * The results of every scope's work, or a failure naming each scope
 * still running when the bound passed.
 */
async function settleWithin<ResultType>(scopeWork: readonly Promise<ResultType>[]): Promise<readonly ResultType[]>
{
    const settledScopes = new Set<number>();
    let boundTimer: ReturnType<typeof setTimeout> | null = null;
    const bound = new Promise<never>((_resolve, reject) =>
    {
        boundTimer = setTimeout(() =>
        {
            const runningScopes = scopeWork.map((_work, scopeIndex) => scopeIndex).filter((scopeIndex) => settledScopes.has(scopeIndex) === false);

            reject(new Error(`scopes still running after ${SETTLE_BOUND_MS}ms: ${runningScopes.join(", ")}`));
        }, SETTLE_BOUND_MS);
    });

    try
    {
        return await Promise.race([
            Promise.all(scopeWork.map(async (work, scopeIndex) =>
            {
                const result = await work;

                settledScopes.add(scopeIndex);
                return result;
            })),
            bound,
        ]);
    }
    finally
    {
        if (boundTimer !== null)
        {
            clearTimeout(boundTimer);
        }
    }
}

/** The title scope `scopeIndex` gives the row. */
function titleOf(scopeIndex: number): string
{
    return `title from scope ${scopeIndex}`;
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("fifty request scopes running at once over the same rows", () => {
    test("each holds an object of its own for the row, the same object each time it finds it, and its commit writes its own change alone", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const firstScopeCommitted = Promise.withResolvers<void>();

        const heldObjects = await settleWithin(Array.from({ length: SCOPE_COUNT }, async (_unused, scopeIndex) =>
            await runInTestRequestScope(async () =>
            {
                const note = await repository.findOrFail(1);

                await yieldToOtherScopes();
                note.title = titleOf(scopeIndex);
                repository.stage(note);
                await yieldToOtherScopes();

                if (scopeIndex % 2 === 0)
                {
                    await database.engine.commit();
                }
                else
                {
                    database.engine.discard();
                }

                if (scopeIndex === 0)
                {
                    firstScopeCommitted.resolve();
                }

                // The first scope's commit has written the row by now; the
                // identity map still answers with this scope's own object.
                await firstScopeCommitted.promise;
                expect(await repository.findOrFail(1)).toBe(note);

                // The title is read here, in the scope's own request: the
                // object refuses any code outside it.
                return { note: note, title: note.title };
            })
        ));

        expect(new Set(heldObjects.map((held) => held.note)).size).toBe(SCOPE_COUNT);
        expect(heldObjects.map((held) => held.title)).toEqual(Array.from({ length: SCOPE_COUNT }, (_unused, scopeIndex) => titleOf(scopeIndex)));

        const updateParameters = database.statements()
            .filter((statement) => statement.text.startsWith("update "))
            .map((statement) => statement.parameters);
        const committingScopes = Array.from({ length: SCOPE_COUNT }, (_unused, scopeIndex) => scopeIndex).filter((scopeIndex) => scopeIndex % 2 === 0);

        expect(updateParameters.map((parameters) => String(parameters[0])).sort()).toEqual(committingScopes.map((scopeIndex) => titleOf(scopeIndex)).sort());
        expect(updateParameters.every((parameters) => parameters.length === 2 && parameters[1] === 1)).toBe(true);
    });

    test("a scope's commit writes nothing another scope staged, while that scope waits to commit its own", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const releaseWaitingScopes = Promise.withResolvers<void>();
        const waitingScopesStaged: Promise<void>[] = [];

        const waitingScopes = Array.from({ length: SCOPE_COUNT - 1 }, async (_unused, scopeIndex) =>
        {
            const staged = Promise.withResolvers<void>();

            waitingScopesStaged.push(staged.promise);

            return await runInTestRequestScope(async () =>
            {
                repository.stage(repository.make({ title: titleOf(scopeIndex), body: "staged while another scope committed" }));
                staged.resolve();
                await releaseWaitingScopes.promise;
                await database.engine.commit();
            });
        });

        await Promise.all(waitingScopesStaged);

        const committingScope = runInTestRequestScope(async () =>
        {
            const note = await repository.findOrFail(2);

            note.body = "the committing scope's change";
            repository.stage(note);
            await database.engine.commit();
        });

        await settleWithin([committingScope]);

        expect(database.writeStatements()).toEqual(['update "notes" set "body" = $1 where "notes"."id" = $2']);

        releaseWaitingScopes.resolve();
        await settleWithin(waitingScopes);

        expect(database.insertedRowsSoFar().map((row) => row.cells.get("title")).sort()).toEqual(
            Array.from({ length: SCOPE_COUNT - 1 }, (_unused, scopeIndex) => titleOf(scopeIndex)).sort()
        );
    });

    test("an object one scope loaded is refused when another scope running beside it stages it, and the loading scope's commit writes it", async () => {
        const database = bindDatabase();
        const repository = new NoteRepository();
        const loaded = Promise.withResolvers<MutableRow<typeof notes>>();
        const refused = Promise.withResolvers<void>();

        const [refusal] = await settleWithin<unknown>([
            runInTestRequestScope(async () =>
            {
                const noteFromElsewhere = await loaded.promise;
                const crossRequestRefusal = FailureCapture.thrown(() => repository.stage(noteFromElsewhere), RequestOwnedObjectError);

                refused.resolve();
                return crossRequestRefusal;
            }),
            runInTestRequestScope(async () =>
            {
                const note = await repository.findOrFail(1);

                note.title = "the loading scope's change";
                loaded.resolve(note);
                await refused.promise;
                repository.stage(note);
                await database.engine.commit();

                return null;
            }),
        ]);

        expect([(refusal as RequestOwnedObjectError).reason, (refusal as RequestOwnedObjectError).tableName]).toEqual(["other-request", "notes"]);
        expect(database.statements().filter((statement) => statement.text.startsWith("update ")).map((statement) => statement.parameters)).toEqual([
            ["the loading scope's change", 1],
        ]);
    });
});
