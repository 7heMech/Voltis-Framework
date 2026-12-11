import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { CompilerRun } from "./CompilerRun";
import { DeclarationBuild } from "./DeclarationBuild";
import { PackageEntryPoints } from "./PackageEntryPoints";
import type { DeclarationCheckOptions } from "./Types/DeclarationCheckOptions";
import type { DeclarationCheckResult } from "./Types/DeclarationCheckResult";

type DeclarationCheckProject = {
    readonly extends: string;
    readonly compilerOptions: Readonly<Record<string, boolean | readonly string[] | Record<string, string[]>>>;
    readonly include: readonly string[];
};

/**
 * Type-checks a package's tests against its declaration files, in
 * place of its source.
 *
 * An installed application reads the framework's types from the
 * declarations a release builds, and a declaration can say less than
 * the source it came from: it keeps a private member's name and drops
 * its type, for one. A type the source refuses can then be accepted
 * from the declarations, with nothing in the framework's own
 * type-check to show it, because that check reads the source.
 *
 * The package's tests hold what its types must accept and what they
 * must refuse, the refusals as `@ts-expect-error` lines. So this check
 * builds the declarations, then type-checks every test and test helper
 * with each import of the package answered by a declaration. An
 * expected error that no longer happens, or a new error, fails it.
 *
 * It writes only inside temporary folders, which it removes.
 */
export class DeclarationCheck
{
    private static readonly WORKING_DIRECTORY_PREFIX: string = "voltis-declaration-check-";
    private static readonly DECLARATIONS_DIRECTORY_NAME: string = "declarations";
    private static readonly PROJECT_FILE_NAME: string = "tsconfig.json";

    /**
     * The framework's tests and test helpers: the folders its
     * published package leaves out, and the feature tier beside `src/`.
     */
    private static readonly FRAMEWORK_CHECKED_SOURCE_GLOBS: readonly string[] = [
        "src/**/tests/**/*.ts",
        "src/modules/Testing/**/*.ts",
        "tests/**/*.ts",
    ];

    public constructor(private readonly options: DeclarationCheckOptions)
    {
    }

    /**
     * The check of the framework itself, given the framework package's
     * folder.
     */
    public static forFramework(frameworkRootPath: string): DeclarationCheck
    {
        return new DeclarationCheck({
            packageRootPath: frameworkRootPath,
            nodeModulesPath: joinPath(frameworkRootPath, "node_modules"),
            checkedSourceGlobs: DeclarationCheck.FRAMEWORK_CHECKED_SOURCE_GLOBS,
        });
    }

    public async run(): Promise<DeclarationCheckResult>
    {
        // The real path, so every file under the folder has one spelling
        // however the compiler reaches it.
        const workingDirectoryPath = await realpath(
            await mkdtemp(joinPath(tmpdir(), DeclarationCheck.WORKING_DIRECTORY_PREFIX))
        );

        try
        {
            const declarationsPath = joinPath(workingDirectoryPath, DeclarationCheck.DECLARATIONS_DIRECTORY_NAME);
            const buildResult = await new DeclarationBuild({
                packageRootPath: this.options.packageRootPath,
                outputDirectoryPath: declarationsPath,
                nodeModulesPath: this.options.nodeModulesPath,
                excludedSourceGlobs: this.options.checkedSourceGlobs,
            }).build();

            if (buildResult.outcome === "failed")
            {
                return { outcome: "declarations-not-built", diagnostics: buildResult.diagnostics };
            }

            // A declaration names the types of the package's dependencies.
            // Linked beside the declarations, the dependencies resolve to
            // the files the tests' own imports resolve to, so a type from
            // one of them is one type on both sides.
            await symlink(this.options.nodeModulesPath, joinPath(workingDirectoryPath, "node_modules"), "dir");

            const projectFilePath = joinPath(workingDirectoryPath, DeclarationCheck.PROJECT_FILE_NAME);
            const entryPoints = await PackageEntryPoints.read(this.options.packageRootPath);

            await writeFile(
                projectFilePath,
                JSON.stringify(this.composeProject(entryPoints, declarationsPath), null, 4),
                "utf-8"
            );

            const checkResult = await new CompilerRun(this.options.nodeModulesPath).run(projectFilePath);

            if (checkResult.outcome === "failed")
            {
                return { outcome: "failed", diagnostics: checkResult.diagnostics };
            }

            return { outcome: "passed" };
        }
        finally
        {
            await rm(workingDirectoryPath, { recursive: true, force: true });
        }
    }

    /**
     * The compiler project of the check: the package's own settings,
     * its tests and helpers as the files to check, and `paths` that
     * answer every import of the package with a declaration.
     *
     * A test helper is not published, so it has no declaration. Its
     * import finds nothing under the declarations and resolves to its
     * source, as it does in the package's own type-check.
     */
    private composeProject(entryPoints: PackageEntryPoints, declarationsPath: string): DeclarationCheckProject
    {
        return {
            extends: joinPath(this.options.packageRootPath, "tsconfig.json"),
            compilerOptions: {
                noEmit: true,
                declaration: false,
                composite: false,
                incremental: false,
                paths: entryPoints.compilerPathsInto(declarationsPath),
                typeRoots: [joinPath(this.options.nodeModulesPath, "@types")],
            },
            include: this.options.checkedSourceGlobs.map(
                (checkedSourceGlob) => joinPath(this.options.packageRootPath, checkedSourceGlob)
            ),
        };
    }
}
