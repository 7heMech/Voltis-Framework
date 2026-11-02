import { afterEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { Handler } from "@voltis/modules/Application/Handler";
import { Service } from "@voltis/modules/Application/Service";
import { DependencyMapCompiler } from "@voltis/modules/Container/MapCompilation/DependencyMapCompiler";
import { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { SaveNoteAction } from "../fixtures/bases-with-constructors/modules/Notes/Application/Actions/SaveNote/SaveNoteAction";
import { SaveNoteHandler } from "../fixtures/bases-with-constructors/modules/Notes/Application/Actions/SaveNote/SaveNoteHandler";
import { NoteImporter } from "../fixtures/bases-with-constructors/modules/Notes/Application/Services/NoteImporter";
import { NoteRepository } from "../fixtures/bases-with-constructors/modules/Notes/Infrastructure/Persistence/NoteRepository";

/**
 * A handler or an application service takes nothing through its
 * constructor: its unit-of-work methods reach the request's unit of
 * work through the framework, so a subclass declares a constructor only
 * for dependencies of its own, calling `super()` bare. The container
 * resolves such a class from the constructor parameters its source scan
 * finds — a contract through the binding its name is bound by, a class
 * by its own key — and the resolved instance commits as any base does.
 *
 * The fixture is a committed userland tree, scanned by the real
 * dependency map compiler: this test imports the handler and the
 * service from it, and the container resolves those same classes.
 */

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/bases-with-constructors", import.meta.url));
const HANDLER_CLASS_KEY = "modules/Notes/Application/Actions/SaveNote/SaveNoteHandler.ts#SaveNoteHandler";
const SERVICE_CLASS_KEY = "modules/Notes/Application/Services/NoteImporter.ts#NoteImporter";
const BODY_POLICY_CLASS_KEY = "modules/Notes/Domain/Services/NoteBodyPolicy.ts#NoteBodyPolicy";

const boundDatabases: FakeOrmDatabase[] = [];

async function compileFixture(): Promise<Awaited<ReturnType<DependencyMapCompiler["compile"]>>>
{
    return await new DependencyMapCompiler().compile({ basePath: FIXTURE_ROOT, useCache: false });
}

async function buildUnboundFixtureContainer(): Promise<ServiceContainer>
{
    const artefacts = await compileFixture();

    return new ServiceContainer({
        basePath: FIXTURE_ROOT,
        dependencyMap: artefacts.dependencyMap,
        classNameIndex: artefacts.classNameIndex,
    });
}

/** The fixture's container, with the repository contract bound as a module's service provider binds it. */
async function buildFixtureContainer(): Promise<ServiceContainer>
{
    const container = await buildUnboundFixtureContainer();

    container.bind("NoteRepositoryInterface", NoteRepository);

    return container;
}

function bindDatabase(): FakeOrmDatabase
{
    const database = FakeOrmDatabase.bind();

    boundDatabases.push(database);

    return database;
}

/** The first word of each statement the database was sent. */
function verbsOf(database: FakeOrmDatabase): readonly string[]
{
    return database.statements().map((statement) => statement.text.split(" ")[0] as string);
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("a handler and an application service declaring their own constructors", () => {
    test("the source scan records each one's own dependencies past the app's shared base: the contract by its name, the domain service by its key", async () => {
        const artefacts = await compileFixture();

        for (const classKey of [HANDLER_CLASS_KEY, SERVICE_CLASS_KEY])
        {
            const parameters = artefacts.dependencyMap.get(classKey)?.constructorParameters ?? [];

            expect(parameters.map((parameter) => [parameter.declaredTypeName, parameter.dependencyKey])).toEqual([
                ["NoteRepositoryInterface", null],
                ["NoteBodyPolicy", BODY_POLICY_CLASS_KEY],
            ]);
        }
    });

    test("pass the container's boot-time graph check with the contract bound", async () => {
        const container = await buildFixtureContainer();

        container.bind("SaveNoteHandlerToken", SaveNoteHandler);
        container.bind("NoteImporterToken", NoteImporter);

        expect(() => container.validateGraph()).not.toThrow();
    });

    test("with the contract left unbound, the graph check refuses at boot, naming the parameter and the contract to bind", async () => {
        const container = await buildUnboundFixtureContainer();

        container.bind("SaveNoteHandlerToken", SaveNoteHandler);

        const refusal = FailureCapture.thrown(() => container.validateGraph(), Error);

        expect(refusal.message).toContain("unresolvable constructor parameter 'notes: NoteRepositoryInterface'");
        expect(refusal.message).toContain("Bind 'NoteRepositoryInterface'");
    });

    test("a resolved handler stages through its injected contract and commits, handing back the key the INSERT returned", async () => {
        const database = bindDatabase();
        const handler = await (await buildFixtureContainer()).resolve(SaveNoteHandler);

        expect(handler).toBeInstanceOf(Handler);

        const noteId = await runInTestRequestScope(async () => await handler.handle(new SaveNoteAction("  a note  ")));

        // The body arrives trimmed, so the injected domain service ran;
        // the id is the fake's first generated key, so the commit applied.
        expect(database.writeStatements()).toHaveLength(1);
        expect(database.statements()[0]?.parameters).toEqual(["a note"]);
        expect(noteId).toBe(101);
    });

    test("a resolved service imports in one transaction, its commit flushing into it, and hands back each note's key", async () => {
        const database = bindDatabase();
        const importer = await (await buildFixtureContainer()).resolve(NoteImporter);

        expect(importer).toBeInstanceOf(Service);

        const noteIds = await runInTestRequestScope(async () => await importer.import([" first ", "second "]));

        // A row whose key the database fills goes alone, so each note is
        // its own INSERT, in the order the service staged them.
        expect(noteIds).toEqual([101, 102]);
        expect(verbsOf(database)).toEqual(["begin", "savepoint", "insert", "insert", "release", "commit"]);
        expect(database.statements().filter((statement) => statement.text.startsWith("insert")).map((statement) => statement.parameters)).toEqual([
            ["first"],
            ["second"],
        ]);
    });
});
