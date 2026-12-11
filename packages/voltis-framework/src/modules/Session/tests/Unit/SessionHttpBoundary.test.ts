import { describe, expect, test } from "bun:test";

import { RuntimeImportGraph } from "#voltis/modules/Testing/Internal/Boundaries/RuntimeImportGraph";

/**
 * The HTTP kernel saves a request's session and sends its cookie through
 * a contract of Http's own (`Http/Session/Contracts/RequestSessionBinding`)
 * that the Session module implements, so Http imports the Session
 * module's types and none of its code. A runtime path from Http into
 * Session would close a cycle, Session importing Http's cookies and
 * exceptions, and load the session into every app that boots HTTP. This
 * scan reads the real source.
 */

const graph = RuntimeImportGraph.ofFramework();

describe("Http and the Session module", () =>
{
    test("no file of the Http module has a runtime path into the Session module", () =>
    {
        const httpFiles = graph.sourceFilesUnder(graph.modulesRoot)
            .filter((filePath) => graph.relativeToModules(filePath).startsWith("Http/"))
            .filter((filePath) => graph.relativeToModules(filePath).includes("/tests/") === false);

        // The scan must see the kernel, or it would pass for the wrong reason.
        expect(httpFiles.map((filePath) => graph.relativeToModules(filePath))).toContain("Http/HttpKernel.ts");

        const pathsIntoSession = httpFiles.flatMap((filePath) =>
        {
            const pathIn = graph.shortestRuntimePath(filePath, (modulesRelativePath) => modulesRelativePath.startsWith("Session/"));

            return pathIn === null ? [] : [pathIn.map((step) => graph.relativeToModules(step)).join(" -> ")];
        });

        expect(pathsIntoSession).toEqual([]);
    });

    test("Http's files that name the Session module do so for types alone", () =>
    {
        const httpFilesNamingSession = graph.sourceFilesUnder(graph.modulesRoot)
            .filter((filePath) => graph.relativeToModules(filePath).startsWith("Http/"))
            .filter((filePath) => graph.importsOf(filePath).some((statement) => statement.specifier.startsWith("#voltis/modules/Session/")));

        for (const filePath of httpFilesNamingSession)
        {
            expect([graph.relativeToModules(filePath), graph.runtimeSpecifiersOf(filePath).filter((specifier) => specifier.startsWith("#voltis/modules/Session/"))])
                .toEqual([graph.relativeToModules(filePath), []]);
        }
    });
});
