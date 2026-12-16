import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, test } from "bun:test";

import { RequestOwnedObjectError } from "#voltis/modules/Database/Errors/RequestOwnedObjectError";
import { UntrackedRowError } from "#voltis/modules/Database/Errors/UntrackedRowError";
import { belongsTo } from "#voltis/modules/Database/Orm/Helpers/belongsTo";
import { relations } from "#voltis/modules/Database/Orm/Helpers/relations";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { foreignId } from "#voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "#voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "#voltis/modules/Database/Schema/Helpers/integer";
import { softDeletes } from "#voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInEndingTestRequestScope, runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { RequestOwnedObjectReason } from "#voltis/modules/Database/Types/RequestOwnedObjectReason";
import type { ReferencedColumn } from "#voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * The one ownership gate every repository call that takes an object
 * goes through: `UnitOfWorkState.requireUsableObject()`, which refuses
 * another request's object, tracked or not, and one whose request has
 * ended, with the object's own `RequestOwnedObjectError`, before any
 * SQL and before the unit of work holds or changes anything. Each
 * public method of the repository bases is classified here as taking
 * an object the application holds, or not, so a method added to a base
 * fails this suite until it is classified — and, if it takes an object,
 * shown to refuse another request's, whichever way that request came
 * by it.
 */

const agents = table("agents", { id: idPrimaryKey(), name: text() });
const tickets = table("tickets", {
    id: idPrimaryKey(),
    subject: text(),
    agentId: foreignId((): ReferencedColumn => agents.id),
    version: integer().default(1),
    ...softDeletes(),
}, { softDeletes: true, versionColumn: true });

class TicketRepository extends TableRepository<typeof tickets>
{
    protected readonly table = tickets;

    public readonly relations = relations(tickets, { agent: belongsTo(agents, tickets.agentId) });
}

type Ticket = Awaited<ReturnType<TicketRepository["findOrFail"]>>;

/** What each public method does with an object the application holds. */
type MethodClassification =
    | { readonly takesObject: false }
    | { readonly takesObject: true; readonly call: (repository: TicketRepository, foreignTicket: Ticket) => Promise<unknown> | unknown };

/**
 * Every public method of `RepositoryCore` and `TableRepository`, and
 * the ones `AggregateRepository` adds. A method here that takes an
 * object is called with a ticket another request loaded, and must
 * refuse it through the gate.
 */
const PUBLIC_METHODS: Readonly<Record<string, MethodClassification>> = {
    // Views and reads take keys, handles or nothing, never an object.
    read: { takesObject: false },
    write: { takesObject: false },
    withTrashed: { takesObject: false },
    onlyTrashed: { takesObject: false },
    with: { takesObject: false },
    find: { takesObject: false },
    findOrFail: { takesObject: false },
    findMany: { takesObject: false },
    all: { takesObject: false },
    query: { takesObject: false },
    make: { takesObject: false },
    firstOrCreate: { takesObject: false },
    updateOrCreate: { takesObject: false },
    // Every verb that acts on an object the application holds.
    stage: { takesObject: true, call: (repository, foreignTicket) => repository.stage(foreignTicket) },
    remove: { takesObject: true, call: (repository, foreignTicket) => repository.remove(foreignTicket) },
    hardDelete: { takesObject: true, call: (repository, foreignTicket) => repository.hardDelete(foreignTicket) },
    restore: { takesObject: true, call: (repository, foreignTicket) => repository.restore(foreignTicket) },
    unstage: { takesObject: true, call: (repository, foreignTicket) => repository.unstage(foreignTicket) },
    versionOf: { takesObject: true, call: (repository, foreignTicket) => repository.versionOf(foreignTicket) },
    expectVersion: { takesObject: true, call: (repository, foreignTicket) => repository.expectVersion(foreignTicket, 1) },
    load: { takesObject: true, call: async (repository, foreignTicket) => await repository.load(foreignTicket, repository.relations.agent) },
    persisted: { takesObject: true, call: (repository, foreignTicket) => repository.persisted(foreignTicket) },
};

/** How another request came by the object a case hands over, and the refusal that names it. */
const FOREIGN_ORIGINS: readonly (readonly [string, (repository: TicketRepository) => Promise<Ticket>, RequestOwnedObjectReason])[] = [
    ["loaded by another request", async (repository) => await runInTestRequestScope(async () => await repository.findOrFail(1)), "other-request"],
    ["made by another request, which no unit of work tracks yet", async (repository) => await runInTestRequestScope(() => repository.make({ subject: "Made elsewhere", agentId: 7 }) as Ticket), "other-request"],
    ["loaded by a request that has ended", async (repository) => await runInEndingTestRequestScope(async () => await repository.findOrFail(1)), "request-ended"],
];

const OBJECT_TAKING_METHODS = Object.entries(PUBLIC_METHODS).flatMap(([name, classification]) =>
    classification.takesObject ? [[name, classification.call] as const] : []
);

/**
 * The public instance members a repository base declares, read from
 * its source, since TypeScript's visibility is in the source alone:
 * every `public` method and getter, static members aside.
 */
function publicMemberNamesDeclaredIn(sourceFileName: string): readonly string[]
{
    const source = readFileSync(fileURLToPath(new URL(`../../Orm/Repositories/${sourceFileName}`, import.meta.url)), "utf-8");

    return [...source.matchAll(/^    public (?:(?:override|async|get) )*([a-zA-Z]+)\s*[<(]/gm)].map((match) => match[1] as string);
}

const boundDatabases: FakeOrmDatabase[] = [];

function bindTickets(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind()
        .hold("agents", [{ id: 7, name: "Ada" }])
        .hold("tickets", [{ id: 1, subject: "Printer", agent_id: 7, version: 1, deleted_at: null }]);

    boundDatabases.push(database);

    return database;
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("the repository ownership gate", () => {
    test("every public member of the repository bases is classified here, so a new one is not shipped without a decision", () => {
        const declaredNames = [...new Set([
            ...publicMemberNamesDeclaredIn("RepositoryCore.ts"),
            ...publicMemberNamesDeclaredIn("TableRepository.ts"),
            ...publicMemberNamesDeclaredIn("AggregateRepository.ts"),
        ])].sort();

        // Non-vacuity: the scan reads the bases' real surface.
        expect(declaredNames).toContain("stage");
        expect(declaredNames).toContain("load");
        expect(declaredNames).toEqual(Object.keys(PUBLIC_METHODS).sort());
    });

    describe.each(FOREIGN_ORIGINS)("an object %s", (_origin, obtainForeignTicket, expectedReason) => {
        test.each(OBJECT_TAKING_METHODS)("%s() refuses it with its own RequestOwnedObjectError, before any SQL, and this request's unit of work holds nothing of it", async (_name, call) => {
            const database = bindTickets();
            const repository = new TicketRepository();
            const foreignTicket = await obtainForeignTicket(repository);
            const statementCountBefore = database.statements().length;

            const nextCommitStatements = await runInTestRequestScope(async () =>
            {
                const refusal = await FailureCapture.rejection(async () => await call(repository, foreignTicket), RequestOwnedObjectError);

                expect(refusal.reason).toBe(expectedReason);

                // Nothing of the object entered this request's unit of
                // work: its next commit has nothing to write, and runs.
                await database.engine.commit();

                return database.statements().length - statementCountBefore;
            });

            expect(nextCommitStatements).toBe(0);
        });
    });
});

describe("the unit of work holds only objects that belong to its request", () => {
    test.each(["stage", "remove", "hardDelete", "restore"] as const)("%s() of a plain object is refused as not-request-owned, before any SQL, and nothing is staged", async (verb) => {
        const database = bindTickets();
        const repository = new TicketRepository();

        const outcome = await runInTestRequestScope(async () =>
        {
            const refusal = FailureCapture.thrown(() => repository[verb]({ id: 1, subject: "A literal", agentId: 7 } as never), UntrackedRowError);

            await database.engine.commit();

            return { reason: refusal.reason, tableName: refusal.tableName, statements: database.statements().length };
        });

        expect(outcome).toEqual({ reason: "not-request-owned", tableName: "tickets", statements: 0 });
    });

    test("a row the repository made in this request is staged and written, as the refusal of a plain one advises", async () => {
        const database = bindTickets();
        const repository = new TicketRepository();

        await runInTestRequestScope(async () =>
        {
            repository.stage(repository.make({ subject: "Made here", agentId: 7 }));
            await database.engine.commit();
        });

        expect(database.writeStatements().filter((statementText) => statementText.startsWith('insert into "tickets"'))).toHaveLength(1);
    });
});
