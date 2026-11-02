import { describe, expect, test } from "bun:test";
import { join, relative } from "node:path";

import { RuntimeImportGraph } from "@voltis/modules/Testing/Internal/Boundaries/RuntimeImportGraph";

/**
 * The Validation module reaches the Database module through ONE seam,
 * `Internal/DatabaseRowProbe`, and the seam imports only files with no
 * runtime import path back into Validation.
 *
 * The Database module already reaches Validation at runtime:
 * `DatabaseManager` and `SelectQueryBuilder` import
 * `PaginationRequestReader`, which imports `v`. A second edge the other
 * way — a Validation file importing the `voltis/database` barrel, the
 * manager, a connection or a query builder — closes an import cycle,
 * and a cycle means one module evaluating while the other has not
 * finished: a class read before its declaration has run. These scans
 * read the real source, so a new import that closes the loop fails
 * here rather than as an undefined class at boot.
 */

const graph = RuntimeImportGraph.ofFramework();
const VALIDATION_ROOT = join(graph.modulesRoot, "Validation");

const SEAM_PATH = join(VALIDATION_ROOT, "Internal", "DatabaseRowProbe.ts");

const DATABASE_SPECIFIER_PREFIX = "@voltis/modules/Database/";

/** Each of these files was checked to have no runtime path back into Validation; the path test below keeps it so. */
const SEAM_DATABASE_IMPORTS = [
    "@voltis/modules/Database/Errors/QueryBuildError",
    "@voltis/modules/Database/Helpers/db",
    "@voltis/modules/Database/Query/Expressions/Expression",
    "@voltis/modules/Database/Schema/ColumnOwnership",
    "@voltis/modules/Database/Schema/ColumnValueDomain",
];

/** The shortest runtime import chain from `startFile` into the Validation module, or `null` when there is none. */
function findRuntimePathIntoValidation(startFile: string): readonly string[] | null
{
    return graph.shortestRuntimePath(startFile, (modulesRelativePath) => modulesRelativePath.startsWith("Validation/"));
}

describe("Validation → Database boundary", () => {
    test("only DatabaseRowProbe imports the Database module at run time", () => {
        const validationFiles = graph.sourceFilesUnder(VALIDATION_ROOT);

        // The scan must see the seam, or it would pass for the wrong reason.
        expect(validationFiles).toContain(SEAM_PATH);
        expect(graph.runtimeSpecifiersOf(SEAM_PATH).some((specifier) => specifier.startsWith(DATABASE_SPECIFIER_PREFIX))).toBe(true);

        const offenders = validationFiles
            .filter((filePath) => filePath !== SEAM_PATH)
            .flatMap((filePath) => graph.runtimeSpecifiersOf(filePath)
                .filter((specifier) => specifier.startsWith(DATABASE_SPECIFIER_PREFIX) || specifier === "voltis/database")
                .map((specifier) => `${relative(VALIDATION_ROOT, filePath)} imports ${specifier}`));

        // The fix is an `import type`, or a method on the seam — never
        // an exemption for the new file.
        expect(offenders).toEqual([]);
    });

    test("no Validation file imports the Database barrel, its main file or its Internal directory — not even for types", () => {
        const offenders = graph.sourceFilesUnder(VALIDATION_ROOT).flatMap((filePath) => graph.importsOf(filePath)
            .filter((statement) =>
                statement.specifier === "voltis/database"
                || statement.specifier === "@voltis/modules/Database/main"
                || statement.specifier.startsWith("@voltis/modules/Database/Internal/"))
            .map((statement) => `${relative(VALIDATION_ROOT, filePath)} imports ${statement.specifier}`));

        expect(offenders).toEqual([]);
    });

    test("the seam's runtime Database imports are exactly the vetted files", () => {
        const seamDatabaseImports = graph.runtimeSpecifiersOf(SEAM_PATH)
            .filter((specifier) => specifier.startsWith(DATABASE_SPECIFIER_PREFIX))
            .toSorted();

        // A new entry is a deliberate act: add it here once the path
        // test below passes with it.
        expect(seamDatabaseImports).toEqual(SEAM_DATABASE_IMPORTS);
    });

    test("none of the seam's Database imports has a runtime import path back into Validation", () => {
        const pathsBack = SEAM_DATABASE_IMPORTS.flatMap((specifier) =>
        {
            const pathBack = findRuntimePathIntoValidation(graph.resolve(specifier, SEAM_PATH)!);

            return pathBack === null ? [] : [pathBack.join(" -> ")];
        });

        expect(pathsBack).toEqual([]);
    });

    test("the path walk sees the Database module's existing route into Validation, so a clean result above is a real one", () => {
        // If this ever finds no path, the Database module no longer
        // reaches Validation, and the reason for the seam has changed:
        // revisit the seam's docblock before relaxing anything here.
        const managerPath = findRuntimePathIntoValidation(join(graph.modulesRoot, "Database", "DatabaseManager.ts"));

        expect(managerPath).not.toBeNull();
        expect(managerPath!.some((step) => step.startsWith("Pagination/"))).toBe(true);
    });
});
