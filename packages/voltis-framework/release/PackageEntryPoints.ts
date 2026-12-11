import { readFile } from "node:fs/promises";
import { join as joinPath } from "node:path";
import { UnsupportedEntryPointError } from "./Errors/UnsupportedEntryPointError";

type SourceTargetsByEntryPoint = ReadonlyMap<string, string>;

/**
 * The entry points a package's `package.json` declares, read as the
 * release tooling needs them: each path an import of the package can
 * be written with, and the declaration file that stands for the source
 * file the path names.
 *
 * The committed manifest names one `.ts` file under `src/` for every
 * path in `exports` and `imports`. A declaration build lays its output
 * out as `src/` is, so the declaration of `./src/modules/Http/main.ts`
 * is `modules/Http/main.d.ts` under the folder the build wrote into.
 * This class owns that mapping and refuses a manifest it cannot map,
 * since an entry point without a declaration would send an
 * application's type-check back to the source.
 */
export class PackageEntryPoints
{
    private static readonly SOURCE_FOLDER_PREFIX: string = "./src/";
    private static readonly SOURCE_FILE_EXTENSION: string = ".ts";
    private static readonly DECLARATION_FILE_EXTENSION: string = ".d.ts";
    private static readonly PACKAGE_ROOT_EXPORT: string = ".";
    private static readonly SUBPATH_EXPORT_PREFIX: string = "./";
    private static readonly PRIVATE_IMPORT_PREFIX: string = "#";
    private static readonly WILDCARD: string = "*";

    private constructor(
        private readonly packageName: string,
        private readonly exportedSourceTargets: SourceTargetsByEntryPoint,
        private readonly importedSourceTargets: SourceTargetsByEntryPoint
    )
    {
    }

    public static async read(packageRootPath: string): Promise<PackageEntryPoints>
    {
        const manifestText = await readFile(joinPath(packageRootPath, "package.json"), "utf-8");

        return PackageEntryPoints.fromManifest(JSON.parse(manifestText) as unknown);
    }

    public static fromManifest(manifest: unknown): PackageEntryPoints
    {
        if (PackageEntryPoints.isPlainObject(manifest) === false)
        {
            throw new UnsupportedEntryPointError("package.json", "the manifest is not an object.");
        }

        const packageName = manifest["name"];

        if (typeof packageName !== "string" || packageName.length === 0)
        {
            throw new UnsupportedEntryPointError("name", "the manifest has no package name.");
        }

        return new PackageEntryPoints(
            packageName,
            PackageEntryPoints.readSourceTargets(manifest, "exports"),
            PackageEntryPoints.readSourceTargets(manifest, "imports")
        );
    }

    /**
     * The `paths` of a tsconfig that sends every import of the package,
     * written with its name or with one of its private `#` paths, to
     * the declarations under `declarationsRootPath`.
     *
     * A path with a wildcard is given without an extension, which the
     * compiler adds, so an import with no declaration under the folder
     * finds nothing there and resolves as it would without the entry.
     */
    public compilerPathsInto(declarationsRootPath: string): Record<string, string[]>
    {
        const exportedPaths = [...this.exportedSourceTargets].map(
            ([exportedSubpath, sourceTarget]): [string, string[]] => [
                this.importSpecifierOf(exportedSubpath),
                [joinPath(declarationsRootPath, PackageEntryPoints.declarationPathOf(sourceTarget))],
            ]
        );
        const importedPaths = [...this.importedSourceTargets].map(
            ([privateImportPath, sourceTarget]): [string, string[]] => [
                privateImportPath,
                [joinPath(declarationsRootPath, PackageEntryPoints.declarationPathOf(sourceTarget))],
            ]
        );

        return Object.fromEntries([...importedPaths, ...exportedPaths]);
    }

    private importSpecifierOf(exportedSubpath: string): string
    {
        if (exportedSubpath === PackageEntryPoints.PACKAGE_ROOT_EXPORT)
        {
            return this.packageName;
        }

        return `${this.packageName}/${exportedSubpath.slice(PackageEntryPoints.SUBPATH_EXPORT_PREFIX.length)}`;
    }

    /**
     * Where the declaration of a source target sits under the folder a
     * declaration build wrote into: `./src/modules/Http/main.ts` gives
     * `modules/Http/main.d.ts`, and the pattern `./src/*.ts` gives `*`.
     */
    private static declarationPathOf(sourceTarget: string): string
    {
        const pathUnderSource = sourceTarget.slice(
            PackageEntryPoints.SOURCE_FOLDER_PREFIX.length,
            sourceTarget.length - PackageEntryPoints.SOURCE_FILE_EXTENSION.length
        );

        if (pathUnderSource.includes(PackageEntryPoints.WILDCARD))
        {
            return pathUnderSource;
        }

        return `${pathUnderSource}${PackageEntryPoints.DECLARATION_FILE_EXTENSION}`;
    }

    private static readSourceTargets(
        manifest: Record<string, unknown>,
        sectionName: "exports" | "imports"
    ): SourceTargetsByEntryPoint
    {
        const section = manifest[sectionName];

        if (PackageEntryPoints.isPlainObject(section) === false)
        {
            throw new UnsupportedEntryPointError(sectionName, `the manifest has no '${sectionName}' object.`);
        }

        const sourceTargets = new Map<string, string>();

        for (const [entryPoint, target] of Object.entries(section))
        {
            PackageEntryPoints.requireSupportedEntryPoint(sectionName, entryPoint);
            sourceTargets.set(entryPoint, PackageEntryPoints.readSourceTarget(entryPoint, target));
        }

        return sourceTargets;
    }

    private static requireSupportedEntryPoint(sectionName: "exports" | "imports", entryPoint: string): void
    {
        const isExportedPath = entryPoint === PackageEntryPoints.PACKAGE_ROOT_EXPORT
            || entryPoint.startsWith(PackageEntryPoints.SUBPATH_EXPORT_PREFIX);

        if (sectionName === "exports" && isExportedPath === false)
        {
            throw new UnsupportedEntryPointError(entryPoint, "an 'exports' path is '.' or starts with './'.");
        }

        if (sectionName === "imports" && entryPoint.startsWith(PackageEntryPoints.PRIVATE_IMPORT_PREFIX) === false)
        {
            throw new UnsupportedEntryPointError(entryPoint, "an 'imports' path starts with '#'.");
        }
    }

    private static readSourceTarget(entryPoint: string, target: unknown): string
    {
        if (typeof target !== "string")
        {
            throw new UnsupportedEntryPointError(
                entryPoint,
                "its target is not a plain path. The committed manifest names one source file for each entry point."
            );
        }

        const isSourceFile = target.startsWith(PackageEntryPoints.SOURCE_FOLDER_PREFIX)
            && target.endsWith(PackageEntryPoints.SOURCE_FILE_EXTENSION)
            && target.endsWith(PackageEntryPoints.DECLARATION_FILE_EXTENSION) === false;

        if (isSourceFile === false)
        {
            throw new UnsupportedEntryPointError(entryPoint, `its target '${target}' is not a .ts file under src/.`);
        }

        if (target.includes("..") === true)
        {
            throw new UnsupportedEntryPointError(entryPoint, `its target '${target}' leaves src/.`);
        }

        const targetHasWildcard = target.includes(PackageEntryPoints.WILDCARD);
        const entryPointHasWildcard = entryPoint.includes(PackageEntryPoints.WILDCARD);

        if (targetHasWildcard !== entryPointHasWildcard)
        {
            throw new UnsupportedEntryPointError(
                entryPoint,
                `the path and its target '${target}' must both hold a wildcard, or neither.`
            );
        }

        return target;
    }

    private static isPlainObject(candidate: unknown): candidate is Record<string, unknown>
    {
        return typeof candidate === "object" && candidate !== null && Array.isArray(candidate) === false;
    }
}
