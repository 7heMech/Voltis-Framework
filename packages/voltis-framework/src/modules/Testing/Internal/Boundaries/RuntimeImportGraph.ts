import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ImportStatement } from "@voltis/modules/Testing/Internal/Boundaries/Types/ImportStatement";

/**
 * The framework's runtime import graph, read from its source: which
 * files a file loads when it is evaluated, and the paths between them.
 * Boundary tests use it to prove that a seam's imports can never lead
 * back into a module that imports the seam — such a cycle has one
 * module evaluating while the other has not finished, so a class is
 * read before its declaration has run.
 *
 * An `import type`, or a braced clause whose every name is marked
 * `type`, is erased by the compiler and is no edge. The graph follows
 * `@voltis/modules/…` specifiers, the package's own `voltis/…` entry
 * points and relative paths; any other package lies outside the
 * framework. A framework specifier that resolves to no file fails loud:
 * a path the walk cannot follow is one it cannot vouch for.
 */
export class RuntimeImportGraph
{
    public static readonly displayName: string = "RuntimeImportGraph";

    private static readonly STATIC_IMPORT_PATTERN: RegExp = /^\s*(import|export)\s+(type\s+)?([^;]*?)\s+from\s+"([^"]+)"/gm;
    private static readonly SIDE_EFFECT_IMPORT_PATTERN: RegExp = /^\s*import\s+"([^"]+)"/gm;
    private static readonly TYPE_ONLY_CLAUSE_PATTERN: RegExp = /^\{\s*(type\s+[A-Za-z0-9_$]+(\s+as\s+[A-Za-z0-9_$]+)?\s*,?\s*)+\}$/;
    private static readonly MODULES_SPECIFIER_PREFIX: string = "@voltis/modules/";

    /** The `src/modules` directory every `@voltis/modules/…` specifier resolves under. */
    public readonly modulesRoot: string;

    private readonly frameworkRoot: string;
    private readonly packageExports: Readonly<Record<string, string>>;

    /** A graph over the framework package rooted at `frameworkRoot`, the directory holding its `package.json`. */
    public constructor(frameworkRoot: string)
    {
        const packageManifest = JSON.parse(readFileSync(join(frameworkRoot, "package.json"), "utf8")) as { readonly exports?: Record<string, string> };

        this.frameworkRoot = frameworkRoot;
        this.modulesRoot = join(frameworkRoot, "src", "modules");
        this.packageExports = packageManifest.exports ?? {};
    }

    /** The graph over this framework package's own source. */
    public static ofFramework(): RuntimeImportGraph
    {
        return new RuntimeImportGraph(fileURLToPath(new URL("../../../../../", import.meta.url)));
    }

    /**
     * Every shipped source file under `directory`: its `.ts` files, not
     * declaration files, skipping each `tests` directory — tests reach
     * across module boundaries on purpose, and a boundary is about what
     * a module ships.
     */
    public sourceFilesUnder(directory: string): readonly string[]
    {
        const files: string[] = [];

        for (const entry of readdirSync(directory))
        {
            const fullPath = join(directory, entry);

            if (statSync(fullPath).isDirectory())
            {
                if (entry !== "tests")
                {
                    files.push(...this.sourceFilesUnder(fullPath));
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

    /** Every import and re-export statement in a file, side-effect imports included. */
    public importsOf(filePath: string): readonly ImportStatement[]
    {
        const source = readFileSync(filePath, "utf8");
        const statements: ImportStatement[] = [];

        for (const match of source.matchAll(RuntimeImportGraph.STATIC_IMPORT_PATTERN))
        {
            const clause = (match[3] ?? "").trim();

            statements.push({
                specifier: match[4] ?? "",
                isTypeOnly: match[2] !== undefined || RuntimeImportGraph.TYPE_ONLY_CLAUSE_PATTERN.test(clause),
            });
        }

        for (const match of source.matchAll(RuntimeImportGraph.SIDE_EFFECT_IMPORT_PATTERN))
        {
            statements.push({ specifier: match[1] ?? "", isTypeOnly: false });
        }

        return statements;
    }

    /** The specifiers a file loads when it is evaluated. */
    public runtimeSpecifiersOf(filePath: string): readonly string[]
    {
        return this.importsOf(filePath)
            .filter((statement) => statement.isTypeOnly === false)
            .map((statement) => statement.specifier);
    }

    /** The file a specifier loads from `importingFile`, or `null` for a package outside the framework. */
    public resolve(specifier: string, importingFile: string): string | null
    {
        const target = this.targetPathOf(specifier, importingFile);

        if (target === null)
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

        throw new Error(`'${specifier}' in ${this.relativeToModules(importingFile)} resolves to no file`);
    }

    /** Every file `startFile` loads, directly or through others, `startFile` included, as paths under the modules root, sorted. */
    public runtimeClosureOf(startFile: string): readonly string[]
    {
        return [...this.walkFrom(startFile, () => false).reachedFrom.keys()]
            .map((filePath) => this.relativeToModules(filePath))
            .toSorted();
    }

    /**
     * The shortest chain of runtime imports from `startFile` to a file
     * `isTarget` accepts, as paths under the modules root, or `null`
     * when no such chain exists.
     */
    public shortestRuntimePath(startFile: string, isTarget: (modulesRelativePath: string) => boolean): readonly string[] | null
    {
        const walk = this.walkFrom(startFile, isTarget);

        if (walk.target === null)
        {
            return null;
        }

        const chain: string[] = [];

        for (let step: string | null = walk.target; step !== null; step = walk.reachedFrom.get(step) ?? null)
        {
            chain.unshift(this.relativeToModules(step));
        }

        return chain;
    }

    /** A file's path under the modules root, as the boundary tests name files. */
    public relativeToModules(filePath: string): string
    {
        return relative(this.modulesRoot, filePath);
    }

    /** The file a specifier points at before extensions are tried, or `null` outside the framework. */
    private targetPathOf(specifier: string, importingFile: string): string | null
    {
        if (specifier.startsWith(RuntimeImportGraph.MODULES_SPECIFIER_PREFIX))
        {
            return join(this.modulesRoot, specifier.slice(RuntimeImportGraph.MODULES_SPECIFIER_PREFIX.length));
        }

        if (specifier === "voltis" || specifier.startsWith("voltis/"))
        {
            const exportKey = specifier === "voltis" ? "." : `./${specifier.slice("voltis/".length)}`;
            const exportedPath = this.packageExports[exportKey];

            if (exportedPath === undefined)
            {
                throw new Error(`'${specifier}' in ${this.relativeToModules(importingFile)} names no entry in the package exports`);
            }

            return join(this.frameworkRoot, exportedPath);
        }

        if (specifier.startsWith("."))
        {
            return resolve(dirname(importingFile), specifier);
        }

        return null;
    }

    /**
     * A breadth-first walk of the runtime edges from `startFile`, which
     * stops at the first file `isTarget` accepts. `reachedFrom` maps each
     * file reached to the file that first imported it.
     */
    private walkFrom(
        startFile: string,
        isTarget: (modulesRelativePath: string) => boolean
    ): { readonly reachedFrom: ReadonlyMap<string, string | null>; readonly target: string | null }
    {
        const reachedFrom = new Map<string, string | null>([[startFile, null]]);
        const queue = [startFile];

        for (let currentFile = queue.shift(); currentFile !== undefined; currentFile = queue.shift())
        {
            if (isTarget(this.relativeToModules(currentFile)))
            {
                return { reachedFrom: reachedFrom, target: currentFile };
            }

            for (const specifier of this.runtimeSpecifiersOf(currentFile))
            {
                const importedFile = this.resolve(specifier, currentFile);

                if (importedFile !== null && reachedFrom.has(importedFile) === false)
                {
                    reachedFrom.set(importedFile, currentFile);
                    queue.push(importedFile);
                }
            }
        }

        return { reachedFrom: reachedFrom, target: null };
    }
}
