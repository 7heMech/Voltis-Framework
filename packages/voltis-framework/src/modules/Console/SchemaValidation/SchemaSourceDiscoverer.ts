import { realpath } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import { isAbsolute as isAbsolutePath, join as joinPath, relative as relativePath, sep as pathSeparator } from "node:path";

import { SchemaFindingKind } from "@voltis/modules/Database/Schema/Registry/Types/SchemaFindingKind";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import type { DiscoveredSchemaSourceFile } from "@voltis/modules/Console/SchemaValidation/Types/DiscoveredSchemaSourceFile";
import type { SchemaFinding } from "@voltis/modules/Database/Schema/Registry/Types/SchemaFinding";
import type { SchemaSource } from "@voltis/modules/Database/Schema/Registry/Types/SchemaSource";
import type { SchemaSourceDiscovery } from "@voltis/modules/Console/SchemaValidation/Types/SchemaSourceDiscovery";

/**
 * Where table declarations live, by convention: a module's
 * `Infrastructure/Persistence/Schema/` directory or the shared
 * equivalent. A `table()` declared anywhere else is legal and typed,
 * and invisible to this scan.
 */
const schemaSourceGlobPatterns: readonly string[] = [
    "modules/*/Infrastructure/Persistence/Schema/**/*.ts",
    "shared/Infrastructure/Persistence/Schema/**/*.ts",
];

const scanRootDirectories: readonly string[] = ["modules", "shared"];

const excludedFilePatterns: readonly string[] = [
    "**/node_modules/**",
    "**/tests/**",
    "**/*.test.ts",
    "**/*.spec.ts",
    "**/*.d.ts",
    "**/dist/**",
    "**/build/**",
];

// Pre-compiled once at module load — static patterns, hot per-file loop.
const excludedFileGlobs: readonly Bun.Glob[] = excludedFilePatterns.map((pattern) => new Bun.Glob(pattern));

/**
 * Finds every schema source file for `schema:validate`, with the same
 * exclusion discipline as the manifest's `CommandSourceDiscoverer`.
 * The scan follows symbolic links, so a linked module directory or a
 * linked schema file is found like any other; the containment that
 * matters is then the real-path check: a file whose real path escapes
 * the app root is reported and never imported, so a link out of the
 * tree cannot pull foreign code into the run.
 */
export class SchemaSourceDiscoverer
{
    public static readonly displayName: string = "SchemaSourceDiscoverer";

    public async discover(basePath: string): Promise<SchemaSourceDiscovery>
    {
        if (scanRootDirectories.some((directory) => SchemaSourceDiscoverer.isDirectory(joinPath(basePath, directory))) === false)
        {
            return { outcome: "no-scan-roots" };
        }

        const realBasePath = await realpath(basePath);
        const files: DiscoveredSchemaSourceFile[] = [];
        const findings: SchemaFinding[] = [];

        for (const globPattern of schemaSourceGlobPatterns)
        {
            const glob = new Bun.Glob(globPattern);
            const scanIterator = glob.scan({ cwd: basePath, onlyFiles: true, absolute: false, followSymlinks: true });

            for await (const relativeFilePath of scanIterator)
            {
                if (this.isExcluded(relativeFilePath))
                {
                    continue;
                }

                const absolutePath = joinPath(basePath, relativeFilePath);
                const source = SchemaSourceDiscoverer.sourceOf(relativeFilePath);
                let realFilePath: string;

                try
                {
                    realFilePath = await realpath(absolutePath);
                }
                catch (resolutionError)
                {
                    // The glob resolves every entry it yields, so this is a
                    // file removed between the yield and the read: one
                    // unreadable entry is a finding for that file, never a
                    // reason to abandon the whole scan.
                    findings.push({
                        kind: SchemaFindingKind.ImportFailed,
                        source,
                        tableName: null,
                        message:
                            `this file could not be resolved on disk — ${SchemaSourceDiscoverer.describeError(resolutionError)} — ` +
                            "it was removed while the scan ran; it was not imported",
                    });

                    continue;
                }

                if (SchemaSourceDiscoverer.isOutsideBasePath(realBasePath, realFilePath))
                {
                    findings.push({
                        kind: SchemaFindingKind.OutsideRoot,
                        source,
                        tableName: null,
                        message: `this file resolves to '${realFilePath}', outside the application root — it was not imported`,
                    });

                    continue;
                }

                files.push({ absolutePath, relativePath: relativeFilePath, source });
            }
        }

        files.sort((left, right) => left.relativePath.localeCompare(right.relativePath));

        return { outcome: "scanned", files, findings };
    }

    private isExcluded(relativeFilePath: string): boolean
    {
        return excludedFileGlobs.some((patternGlob) => patternGlob.match(relativeFilePath));
    }

    /** `modules/<Name>/…` is owned by `Name`; `shared/…` by `shared`. */
    private static sourceOf(relativeFilePath: string): SchemaSource
    {
        const segments = relativeFilePath.split("/");
        const module = segments[0] === "modules" ? (segments[1] ?? "modules") : "shared";

        return { module, file: relativeFilePath };
    }

    /** The `DependencyResolver` shape: a relative route that starts with `..`, or none at all, means the target lives outside the root. */
    private static isOutsideBasePath(realBasePath: string, realFilePath: string): boolean
    {
        const relativeFromBase = relativePath(realBasePath, realFilePath);

        if (relativeFromBase === "")
        {
            return false;
        }

        // A route that IS `..` or starts with `../` escapes the root; a
        // directory whose own name begins with two dots (`..vendored`) is
        // inside it, so the separator is part of the test.
        if (relativeFromBase === ".." || relativeFromBase.startsWith(`..${pathSeparator}`))
        {
            return true;
        }

        return isAbsolutePath(relativeFromBase);
    }

    private static isDirectory(path: string): boolean
    {
        return existsSync(path) && statSync(path).isDirectory();
    }

    private static describeError(error: unknown): string
    {
        return ThrownValueDescriber.messageOf(error);
    }
}
