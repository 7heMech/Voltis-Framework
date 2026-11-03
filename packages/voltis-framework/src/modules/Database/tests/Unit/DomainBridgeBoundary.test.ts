import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { RuntimeImportGraph } from "@voltis/modules/Testing/Internal/Boundaries/RuntimeImportGraph";

/**
 * The Database module reaches the Domain module's internals — value
 * equality, which decides whether a column changed, the identity
 * protocol, which assigns a generated id, and the domain event
 * protocol, which releases an aggregate's events — through ONE file,
 * `Orm/Internal/DomainBridge`. No other file outside the Domain module
 * imports them, not even for a type, so the coupling stays one file
 * wide. And the bridge's imports lead nowhere back into the Database
 * module: it loads them at run time, so a path back would close an
 * import cycle, one module evaluating while the other has not
 * finished. These scans read the real source.
 */

const graph = RuntimeImportGraph.ofFramework();
const BRIDGE_PATH = join(graph.modulesRoot, "Database", "Orm", "Internal", "DomainBridge.ts");
const DOMAIN_INTERNAL_PREFIX = "@voltis/modules/Domain/Internal/";

/** Each was checked to have no runtime path back into the Database module; the path test below keeps it so. */
const BRIDGE_RUNTIME_DOMAIN_IMPORTS = [
    "@voltis/modules/Domain/Internal/DomainEventProtocol",
    "@voltis/modules/Domain/Internal/EntityIdentityProtocol",
    "@voltis/modules/Domain/Internal/EntityOwnership",
    "@voltis/modules/Domain/Internal/StructuralEquality",
];

/** Every shipped file outside the Domain module. */
function filesOutsideDomain(): readonly string[]
{
    return graph.sourceFilesUnder(graph.modulesRoot)
        .filter((filePath) => graph.relativeToModules(filePath).startsWith("Domain/") === false);
}

/** The shortest runtime import chain from `startFile` into the Database module, or `null` when there is none. */
function findRuntimePathIntoDatabase(startFile: string): readonly string[] | null
{
    return graph.shortestRuntimePath(startFile, (modulesRelativePath) => modulesRelativePath.startsWith("Database/"));
}

describe("the Database → Domain bridge", () => {
    test("DomainBridge is the only file outside the Domain module that imports its internals — not even for types", () => {
        const outsideFiles = filesOutsideDomain();

        // The scan must see the bridge, or it would pass for the wrong reason.
        expect(outsideFiles).toContain(BRIDGE_PATH);

        const importersOfInternals = outsideFiles.filter((filePath) => graph.importsOf(filePath)
            .some((statement) => statement.specifier.startsWith(DOMAIN_INTERNAL_PREFIX)));

        // The fix is a method on the bridge, never a second importer.
        expect(importersOfInternals.map((filePath) => graph.relativeToModules(filePath))).toEqual(["Database/Orm/Internal/DomainBridge.ts"]);
    });

    test("the bridge's runtime Domain imports are exactly the vetted files", () => {
        const bridgeDomainImports = graph.runtimeSpecifiersOf(BRIDGE_PATH)
            .filter((specifier) => specifier.startsWith("@voltis/modules/Domain/"))
            .toSorted();

        // A new entry is a deliberate act: add it here once the path
        // test below passes with it.
        expect(bridgeDomainImports).toEqual(BRIDGE_RUNTIME_DOMAIN_IMPORTS);
    });

    test("none of the bridge's Domain imports, nor the Domain barrel, has a runtime path back into the Database module", () => {
        const startFiles = [
            ...BRIDGE_RUNTIME_DOMAIN_IMPORTS.map((specifier) => graph.resolve(specifier, BRIDGE_PATH)!),
            join(graph.modulesRoot, "Domain", "main.ts"),
        ];

        const pathsBack = startFiles.flatMap((startFile) =>
        {
            const pathBack = findRuntimePathIntoDatabase(startFile);

            return pathBack === null ? [] : [pathBack.join(" -> ")];
        });

        expect(pathsBack).toEqual([]);
    });

    test("the walk follows the Domain module's edges out of it, so a clean result above is a real one", () => {
        // The barrel reaches the DateTime module through DomainEvent and
        // the event root it extends.
        const pathToDateTime = graph.shortestRuntimePath(
            join(graph.modulesRoot, "Domain", "main.ts"),
            (modulesRelativePath) => modulesRelativePath.startsWith("DateTime/")
        );

        expect(pathToDateTime).not.toBeNull();
    });
});
