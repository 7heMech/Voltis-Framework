import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, test } from "bun:test";

import { CrossRequestEntityError } from "@voltis/modules/Database/Errors/CrossRequestEntityError";
import { belongsTo } from "@voltis/modules/Database/Orm/Helpers/belongsTo";
import { relations } from "@voltis/modules/Database/Orm/Helpers/relations";
import { TableRepository } from "@voltis/modules/Database/Orm/Repositories/TableRepository";
import { foreignId } from "@voltis/modules/Database/Schema/Helpers/foreignId";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { softDeletes } from "@voltis/modules/Database/Schema/Helpers/softDeletes";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { ReferencedColumn } from "@voltis/modules/Database/Schema/Types/ReferencesThunk";

/**
 * The one ownership gate every repository call that takes an object
 * goes through: `UnitOfWorkState.requireOwnedBy()`, which refuses an
 * object another request's unit of work owns with
 * `CrossRequestEntityError`, before any SQL and before the object's
 * own refusal. Each public method of the repository bases is
 * classified here as taking an object the application holds, or not,
 * so a method added to a base fails this suite until it is classified
 * — and, if it takes an object, shown to refuse another request's.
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
    // `persisted()` answers whether an object is held as stored, by any
    // request, and reads nothing of it: a question, not a use.
    persisted: { takesObject: false },
    // Every verb that acts on an object the application holds.
    stage: { takesObject: true, call: (repository, foreignTicket) => repository.stage(foreignTicket) },
    remove: { takesObject: true, call: (repository, foreignTicket) => repository.remove(foreignTicket) },
    hardDelete: { takesObject: true, call: (repository, foreignTicket) => repository.hardDelete(foreignTicket) },
    restore: { takesObject: true, call: (repository, foreignTicket) => repository.restore(foreignTicket) },
    unstage: { takesObject: true, call: (repository, foreignTicket) => repository.unstage(foreignTicket) },
    versionOf: { takesObject: true, call: (repository, foreignTicket) => repository.versionOf(foreignTicket) },
    expectVersion: { takesObject: true, call: (repository, foreignTicket) => repository.expectVersion(foreignTicket, 1) },
    load: { takesObject: true, call: async (repository, foreignTicket) => await repository.load(foreignTicket, repository.relations.agent) },
};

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

    test.each(Object.entries(PUBLIC_METHODS).filter(([, classification]) => classification.takesObject))("%s() refuses an object another request loaded with CrossRequestEntityError, before any SQL and before the object's own refusal", async (_name, classification) => {
        const database = bindTickets();
        const repository = new TicketRepository();
        const foreignTicket = await runInTestRequestScope(async () => await repository.findOrFail(1));
        const statementCountBefore = database.statements().length;

        if (classification.takesObject === false)
        {
            throw new Error("unreachable: only object-taking methods are run");
        }

        const refusal = await runInTestRequestScope(async () =>
            await FailureCapture.rejection(async () => await classification.call(repository, foreignTicket), CrossRequestEntityError)
        );

        expect(refusal.tableName).toBe("tickets");
        expect(database.statements().length).toBe(statementCountBefore);
    });
});
