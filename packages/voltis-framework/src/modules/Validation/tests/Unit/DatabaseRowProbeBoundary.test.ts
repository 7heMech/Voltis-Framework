import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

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

const MODULES_ROOT = new URL("../../../", import.meta.url).pathname;
const VALIDATION_ROOT = join(MODULES_ROOT, "Validation");
const FRAMEWORK_ROOT = new URL("../../../../../", import.meta.url).pathname;

const SEAM_PATH = join(VALIDATION_ROOT, "Internal", "DatabaseRowProbe.ts");

const DATABASE_SPECIFIER_PREFIX = "@voltis/modules/Database/";

/** Each of these files was checked to have no runtime path back into Validation; the path test below keeps it so. */
const SEAM_DATABASE_IMPORTS = [
    "@voltis/modules/Database/Errors/QueryBuildError",
    "@voltis/modules/Database/Helpers/db",
    "@voltis/modules/Database/Query/Expressions/Expression",
    "@voltis/modules/Database/Schema/ColumnOwnership",
];

type ImportStatement = {
    readonly specifier: string;
    readonly isTypeOnly: boolean;
};

const STATIC_IMPORT_PATTERN = /^\s*(import|export)\s+(type\s+)?([^;]*?)\s+from\s+"([^"]+)"/gm;
const SIDE_EFFECT_IMPORT_PATTERN = /^\s*import\s+"([^"]+)"/gm;
const TYPE_ONLY_CLAUSE_PATTERN = /^\{\s*(type\s+[A-Za-z0-9_$]+(\s+as\s+[A-Za-z0-9_$]+)?\s*,?\s*)+\}$/;

const packageExports = (JSON.parse(readFileSync(join(FRAMEWORK_ROOT, "package.json"), "utf8")) as { exports: Record<string, string> }).exports;

function collectSourceFiles(directory: string): string[]
{
    const files: string[] = [];

    for (const entry of readdirSync(directory))
    {
        const fullPath = join(directory, entry);

        if (statSync(fullPath).isDirectory())
        {
            // Tests reach across module boundaries on purpose; the
            // boundary is about what the module ships.
            if (entry !== "tests")
            {
                files.push(...collectSourceFiles(fullPath));
            }

            continue;
        }

        if (entry.endsWith(".ts") && entry.endsWith(".d.ts") === false)
        {
            files.push(fullPath);
        }
    }

    return files;
}

/**
 * Every import and re-export statement in a file. An `import type`, or
 * a braced clause whose every name is marked `type`, is erased by the
 * compiler and loads nothing at run time.
 */
function readImports(filePath: string): readonly ImportStatement[]
{
    const source = readFileSync(filePath, "utf8");
    const statements: ImportStatement[] = [];

    for (const match of source.matchAll(STATIC_IMPORT_PATTERN))
    {
        const clause = match[3]!.trim();

        statements.push({
            specifier: match[4]!,
            isTypeOnly: match[2] !== undefined || TYPE_ONLY_CLAUSE_PATTERN.test(clause),
        });
    }

    for (const match of source.matchAll(SIDE_EFFECT_IMPORT_PATTERN))
    {
        statements.push({ specifier: match[1]!, isTypeOnly: false });
    }

    return statements;
}

function runtimeSpecifiersOf(filePath: string): readonly string[]
{
    return readImports(filePath)
        .filter((statement) => statement.isTypeOnly === false)
        .map((statement) => statement.specifier);
}

/**
 * The file a framework specifier loads, or `null` for a package outside
 * the framework. A framework specifier that resolves to no file fails
 * loud: a path the walk cannot follow is a path it cannot vouch for.
 */
function resolveSpecifier(specifier: string, importingFile: string): string | null
{
    let target: string | null = null;

    if (specifier.startsWith("@voltis/modules/"))
    {
        target = join(MODULES_ROOT, specifier.slice("@voltis/modules/".length));
    }
    else if (specifier.startsWith("voltis/") || specifier === "voltis")
    {
        const exportKey = specifier === "voltis" ? "." : `./${specifier.slice("voltis/".length)}`;
        const exportedPath = packageExports[exportKey];

        if (exportedPath === undefined)
        {
            throw new Error(`'${specifier}' in ${relative(MODULES_ROOT, importingFile)} names no entry in the package exports`);
        }

        target = join(FRAMEWORK_ROOT, exportedPath);
    }
    else if (specifier.startsWith("."))
    {
        target = resolve(dirname(importingFile), specifier);
    }
    else
    {
        return null;
    }

    for (const candidate of [target, `${target}.ts`, join(target, "index.ts")])
    {
        if (existsSync(candidate) && statSync(candidate).isFile())
        {
            return candidate;
        }
    }

    throw new Error(`'${specifier}' in ${relative(MODULES_ROOT, importingFile)} resolves to no file`);
}

/** The shortest runtime import chain from `startFile` into the Validation module, or `null` when there is none. */
function findRuntimePathIntoValidation(startFile: string): readonly string[] | null
{
    const reachedFrom = new Map<string, string | null>([[startFile, null]]);
    const queue = [startFile];

    while (queue.length > 0)
    {
        const currentFile = queue.shift()!;

        if (currentFile.startsWith(`${VALIDATION_ROOT}/`))
        {
            const chain: string[] = [];

            for (let step: string | null = currentFile; step !== null; step = reachedFrom.get(step) ?? null)
            {
                chain.unshift(relative(MODULES_ROOT, step));
            }

            return chain;
        }

        for (const specifier of runtimeSpecifiersOf(currentFile))
        {
            const importedFile = resolveSpecifier(specifier, currentFile);

            if (importedFile !== null && reachedFrom.has(importedFile) === false)
            {
                reachedFrom.set(importedFile, currentFile);
                queue.push(importedFile);
            }
        }
    }

    return null;
}

describe("Validation → Database boundary", () => {
    test("only DatabaseRowProbe imports the Database module at run time", () => {
        const validationFiles = collectSourceFiles(VALIDATION_ROOT);

        // The scan must see the seam, or it would pass for the wrong reason.
        expect(validationFiles).toContain(SEAM_PATH);
        expect(runtimeSpecifiersOf(SEAM_PATH).some((specifier) => specifier.startsWith(DATABASE_SPECIFIER_PREFIX))).toBe(true);

        const offenders = validationFiles
            .filter((filePath) => filePath !== SEAM_PATH)
            .flatMap((filePath) => runtimeSpecifiersOf(filePath)
                .filter((specifier) => specifier.startsWith(DATABASE_SPECIFIER_PREFIX) || specifier === "voltis/database")
                .map((specifier) => `${relative(VALIDATION_ROOT, filePath)} imports ${specifier}`));

        // The fix is an `import type`, or a method on the seam — never
        // an exemption for the new file.
        expect(offenders).toEqual([]);
    });

    test("no Validation file imports the Database barrel, its main file or its Internal directory — not even for types", () => {
        const offenders = collectSourceFiles(VALIDATION_ROOT).flatMap((filePath) => readImports(filePath)
            .filter((statement) =>
                statement.specifier === "voltis/database"
                || statement.specifier === "@voltis/modules/Database/main"
                || statement.specifier.startsWith("@voltis/modules/Database/Internal/"))
            .map((statement) => `${relative(VALIDATION_ROOT, filePath)} imports ${statement.specifier}`));

        expect(offenders).toEqual([]);
    });

    test("the seam's runtime Database imports are exactly the vetted files", () => {
        const seamDatabaseImports = runtimeSpecifiersOf(SEAM_PATH)
            .filter((specifier) => specifier.startsWith(DATABASE_SPECIFIER_PREFIX))
            .toSorted();

        // A new entry is a deliberate act: add it here once the path
        // test below passes with it.
        expect(seamDatabaseImports).toEqual(SEAM_DATABASE_IMPORTS);
    });

    test("none of the seam's Database imports has a runtime import path back into Validation", () => {
        const pathsBack = SEAM_DATABASE_IMPORTS.flatMap((specifier) =>
        {
            const pathBack = findRuntimePathIntoValidation(resolveSpecifier(specifier, SEAM_PATH)!);

            return pathBack === null ? [] : [pathBack.join(" -> ")];
        });

        expect(pathsBack).toEqual([]);
    });

    test("the path walk sees the Database module's existing route into Validation, so a clean result above is a real one", () => {
        // If this ever finds no path, the Database module no longer
        // reaches Validation, and the reason for the seam has changed:
        // revisit the seam's docblock before relaxing anything here.
        const managerPath = findRuntimePathIntoValidation(join(MODULES_ROOT, "Database", "DatabaseManager.ts"));

        expect(managerPath).not.toBeNull();
        expect(managerPath!.some((step) => step.startsWith("Pagination/"))).toBe(true);
    });
});
