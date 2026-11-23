import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname as dirnamePath, join as joinPath, relative as relativePath, resolve as resolvePath } from "node:path";

/**
 * The client runs in a browser: an application's Vite bundles this
 * source into its pages, and its front-end type-check reads it. Neither
 * knows the framework's `@voltis` alias, and no browser has Bun's or
 * Node's modules, so every file of the client imports relatively, and
 * from outside the module only `Result`, which imports nothing. The
 * runtime closure of `Client/main.ts`, what a page's bundle would hold,
 * is pinned to exactly those files.
 */

const CLIENT_FOLDER = resolvePath(new URL("../../", import.meta.url).pathname);
const MODULES_FOLDER = dirnamePath(CLIENT_FOLDER);
const RESULT_FILE = joinPath(MODULES_FOLDER, "Utilities", "Result", "Result.ts");

/** Every import specifier in `source`, type-only imports and re-exports included. */
function specifiersIn(source: string): readonly string[]
{
    return [...source.matchAll(/(?:import|export)\s[^;]*?from\s+"([^"]+)"/gsu)].map((importMatch) => importMatch[1] ?? "");
}

/** The client's runtime source files, outside its tests. */
function clientSourceFiles(folder: string = CLIENT_FOLDER): readonly string[]
{
    return readdirSync(folder).flatMap((entry) =>
    {
        const entryPath = joinPath(folder, entry);

        if (statSync(entryPath).isDirectory())
        {
            return entry === "tests" ? [] : clientSourceFiles(entryPath);
        }

        return entry.endsWith(".ts") ? [entryPath] : [];
    });
}

/** The files a bundle starting at `entryFile` would hold: runtime imports only, followed to the end. */
function runtimeClosureOf(entryFile: string): readonly string[]
{
    const transpiler = new Bun.Transpiler({ loader: "ts" });
    const reached = new Set<string>();
    const toVisit = [entryFile];

    while (toVisit.length > 0)
    {
        const file = toVisit.pop() as string;

        if (reached.has(file))
        {
            continue;
        }

        reached.add(file);

        for (const runtimeImport of transpiler.scanImports(readFileSync(file, "utf-8")))
        {
            toVisit.push(`${resolvePath(dirnamePath(file), runtimeImport.path)}.ts`);
        }
    }

    return [...reached].map((file) => relativePath(MODULES_FOLDER, file)).sort();
}

describe("the client module's boundary", () =>
{
    test("the scan finds the client's files, so a moved folder cannot empty it", () =>
    {
        expect(clientSourceFiles().length).toBeGreaterThanOrEqual(10);
    });

    test("no file of the client imports through @voltis/, a bare package, bun or node:", () =>
    {
        const nonRelativeImports = clientSourceFiles().flatMap((file) =>
            specifiersIn(readFileSync(file, "utf-8"))
                .filter((specifier) => specifier.startsWith("./") === false && specifier.startsWith("../") === false)
                .map((specifier) => `${relativePath(CLIENT_FOLDER, file)}: ${specifier}`)
        );

        expect(nonRelativeImports).toEqual([]);
    });

    test("from outside the module, the client imports Result and nothing else", () =>
    {
        const outsideImports = clientSourceFiles().flatMap((file) =>
            specifiersIn(readFileSync(file, "utf-8"))
                .map((specifier) => resolvePath(dirnamePath(file), specifier))
                .filter((importedPath) => importedPath.startsWith(`${CLIENT_FOLDER}/`) === false)
                .map((importedPath) => `${relativePath(MODULES_FOLDER, importedPath)}.ts`)
        );

        expect([...new Set(outsideImports)]).toEqual([relativePath(MODULES_FOLDER, RESULT_FILE)]);
    });

    test("the runtime closure of Client/main.ts holds the client's runtime files and Result, which imports nothing", () =>
    {
        expect(runtimeClosureOf(joinPath(CLIENT_FOLDER, "main.ts"))).toEqual([
            "Client/Errors/ClientError.ts",
            "Client/Errors/CrossOriginRequestError.ts",
            "Client/Errors/RedirectedRequestError.ts",
            "Client/Errors/RequestFailedError.ts",
            "Client/Errors/ValidationFailedError.ts",
            "Client/VoltisClient.ts",
            "Client/main.ts",
            "Utilities/Result/Result.ts",
        ]);
        expect(specifiersIn(readFileSync(RESULT_FILE, "utf-8"))).toEqual([]);
    });
});
