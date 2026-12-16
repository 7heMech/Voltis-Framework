import { describe, expect, test } from "bun:test";

import { RuntimeImportGraph } from "#voltis/modules/Testing/Internal/Boundaries/RuntimeImportGraph";

/**
 * The HTTP kernel reaches the signed-in user through a contract of
 * Http's own (`Http/Auth/Contracts/RequestAuthBinding`) that the Auth
 * module implements, and names the Auth module's types, `RequestAuth`
 * and `AuthUser`, for `context.auth` and `context.user`. So Http imports
 * the Auth module's types and none of its code. A runtime path from Http
 * into Auth would load the auth system into every app that boots HTTP,
 * an app with no users table included, and close a cycle, since Auth
 * imports Http's exceptions and middleware. This scan reads the real
 * source, as `SessionHttpBoundary` does for the Session module.
 */

const graph = RuntimeImportGraph.ofFramework();

/** Every source file of the Http module, its tests left out. */
function httpSourceFiles(): readonly string[]
{
    return graph.sourceFilesUnder(graph.modulesRoot)
        .filter((filePath) => graph.relativeToModules(filePath).startsWith("Http/"))
        .filter((filePath) => graph.relativeToModules(filePath).includes("/tests/") === false);
}

describe("Http and the Auth module", () =>
{
    test("no file of the Http module has a runtime path into the Auth module", () =>
    {
        const httpFiles = httpSourceFiles();

        // The scan must see the context, which names the Auth module's
        // types, or it would pass for the wrong reason.
        expect(httpFiles.map((filePath) => graph.relativeToModules(filePath))).toContain("Http/Context.ts");

        const pathsIntoAuth = httpFiles.flatMap((filePath) =>
        {
            const pathIn = graph.shortestRuntimePath(filePath, (modulesRelativePath) => modulesRelativePath.startsWith("Auth/"));

            return pathIn === null ? [] : [pathIn.map((step) => graph.relativeToModules(step)).join(" -> ")];
        });

        expect(pathsIntoAuth).toEqual([]);
    });

    test("Http's files that name the Auth module do so for types alone, and the context and the binding contract are among them", () =>
    {
        const httpFilesNamingAuth = httpSourceFiles()
            .filter((filePath) => graph.importsOf(filePath).some((statement) => statement.specifier.startsWith("#voltis/modules/Auth/")));

        expect(httpFilesNamingAuth.map((filePath) => graph.relativeToModules(filePath))).toEqual(
            expect.arrayContaining(["Http/Context.ts", "Http/Auth/Contracts/RequestAuthBinding.ts"])
        );

        for (const filePath of httpFilesNamingAuth)
        {
            expect([graph.relativeToModules(filePath), graph.runtimeSpecifiersOf(filePath).filter((specifier) => specifier.startsWith("#voltis/modules/Auth/"))])
                .toEqual([graph.relativeToModules(filePath), []]);
        }
    });
});
