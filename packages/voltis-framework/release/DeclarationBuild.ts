import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { CompilerRun } from "./CompilerRun";
import type { CompilerRunResult } from "./Types/CompilerRunResult";
import type { DeclarationBuildOptions } from "./Types/DeclarationBuildOptions";

type DeclarationBuildProject = {
    readonly extends: string;
    readonly compilerOptions: Readonly<Record<string, boolean | string | readonly string[]>>;
    readonly include: readonly string[];
    readonly exclude: readonly string[];
};

/**
 * Builds the declaration files (`.d.ts`) of a package's source: what
 * an installed application's type-check reads in place of the
 * framework's `.ts` files.
 *
 * The build runs the TypeScript compiler over the package's `src/`,
 * under the package's own `tsconfig.json`, writing declarations only.
 * It is a type-check of that source on its own as well, so a file the
 * source imports and the build cannot find fails it.
 *
 * How a release's declarations are built is written here once, for the
 * check that guards them and for the builder of the published package:
 *
 * - Doc comments are kept, so an editor shows them where a declaration
 *   is read.
 * - A declaration map is written beside each declaration. It records
 *   the source file the declaration came from, which is what takes an
 *   editor's "go to definition" to the source when both are in one
 *   package.
 */
export class DeclarationBuild
{
    private static readonly WORKING_DIRECTORY_PREFIX: string = "voltis-declaration-build-";
    private static readonly PROJECT_FILE_NAME: string = "tsconfig.json";

    public constructor(private readonly options: DeclarationBuildOptions)
    {
    }

    public async build(): Promise<CompilerRunResult>
    {
        const workingDirectoryPath = await mkdtemp(joinPath(tmpdir(), DeclarationBuild.WORKING_DIRECTORY_PREFIX));

        try
        {
            const projectFilePath = joinPath(workingDirectoryPath, DeclarationBuild.PROJECT_FILE_NAME);

            await writeFile(projectFilePath, JSON.stringify(this.composeProject(), null, 4), "utf-8");

            return await new CompilerRun(this.options.nodeModulesPath).run(projectFilePath);
        }
        finally
        {
            await rm(workingDirectoryPath, { recursive: true, force: true });
        }
    }

    /**
     * The compiler project of the build. Every path is absolute, so the
     * project file can sit outside the package and nothing is written
     * into the package's folder.
     */
    private composeProject(): DeclarationBuildProject
    {
        const sourceRootPath = joinPath(this.options.packageRootPath, "src");

        return {
            extends: joinPath(this.options.packageRootPath, "tsconfig.json"),
            compilerOptions: {
                noEmit: false,
                emitDeclarationOnly: true,
                declaration: true,
                declarationMap: true,
                removeComments: false,
                composite: false,
                incremental: false,
                rootDir: sourceRootPath,
                outDir: this.options.outputDirectoryPath,
                typeRoots: [joinPath(this.options.nodeModulesPath, "@types")],
            },
            include: [sourceRootPath],
            exclude: this.options.excludedSourceGlobs.map(
                (excludedSourceGlob) => joinPath(this.options.packageRootPath, excludedSourceGlob)
            ),
        };
    }
}
