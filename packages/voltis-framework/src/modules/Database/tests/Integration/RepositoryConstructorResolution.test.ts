import { afterEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { DependencyMapCompiler } from "#voltis/modules/Container/MapCompilation/DependencyMapCompiler";
import { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { FakeOrmDatabase } from "#voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { runInTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import { NoteRepository } from "../fixtures/repository-constructor/modules/Notes/Infrastructure/Persistence/NoteRepository";

/**
 * A repository takes nothing through its constructor: it reaches its
 * connection and the request's unit of work through the Database
 * module's slots, so a subclass declares a constructor only for
 * dependencies of its own, calling `super()` bare. The container
 * resolves such a repository as it resolves any class, from the
 * constructor parameters its source scan finds, and its finders work as
 * any repository's do.
 *
 * The fixture is a committed userland tree, scanned by the real
 * dependency map compiler: this test imports the repository class from
 * it, and the container resolves that same class.
 */

const FIXTURE_ROOT = fileURLToPath(new URL("../fixtures/repository-constructor", import.meta.url));
const REPOSITORY_CLASS_KEY = "modules/Notes/Infrastructure/Persistence/NoteRepository.ts#NoteRepository";
const SEARCH_INDEX_CLASS_KEY = "modules/Notes/Infrastructure/Services/NoteSearchIndex.ts#NoteSearchIndex";

const boundDatabases: FakeOrmDatabase[] = [];

async function compileFixture(): Promise<Awaited<ReturnType<DependencyMapCompiler["compile"]>>>
{
    return await new DependencyMapCompiler().compile({ basePath: FIXTURE_ROOT, useCache: false });
}

async function buildFixtureContainer(): Promise<ServiceContainer>
{
    const artefacts = await compileFixture();

    return new ServiceContainer({
        basePath: FIXTURE_ROOT,
        dependencyMap: artefacts.dependencyMap,
        classNameIndex: artefacts.classNameIndex,
    });
}

afterEach(async () =>
{
    for (const database of boundDatabases.splice(0))
    {
        await database.release();
    }
});

describe("a repository declaring its own constructor", () => {
    test("its source scan records the one dependency it declares, the class it names", async () => {
        const artefacts = await compileFixture();
        const repositoryMetadata = artefacts.dependencyMap.get(REPOSITORY_CLASS_KEY);

        expect(repositoryMetadata?.constructorParameters.map((parameter) => parameter.dependencyKey)).toEqual([SEARCH_INDEX_CLASS_KEY]);
    });

    test("passes the container's boot-time graph check", async () => {
        const container = await buildFixtureContainer();

        container.bind("NoteRepositoryToken", NoteRepository);

        expect(() => container.validateGraph()).not.toThrow();
    });

    test("is resolved with its dependency injected, and its finders read and track rows as any repository's do", async () => {
        const database = FakeOrmDatabase.bind().hold("notes", [
            { id: 1, body: "Voltis ships" },
            { id: 2, body: "Unrelated" },
            { id: 3, body: "More on voltis" },
        ]);

        boundDatabases.push(database);

        const container = await buildFixtureContainer();
        const repository = await container.resolve(NoteRepository);

        expect(repository).toBeInstanceOf(NoteRepository);

        await runInTestRequestScope(async () =>
        {
            const mentioning = await repository.mentioning("voltis");

            // The ids came from the injected index, so it reached the constructor.
            expect(mentioning.map((note) => note.id)).toEqual([1, 3]);
            expect(await repository.find(3)).toBe(mentioning[1] as Awaited<ReturnType<NoteRepository["find"]>>);
        });
    });
});
