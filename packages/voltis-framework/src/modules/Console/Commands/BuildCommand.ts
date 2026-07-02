import { mkdir } from "node:fs/promises";
import { dirname as dirnamePath, resolve as resolvePath } from "node:path";
import { CompileCommand } from "@voltis/modules/Console/Commands/CompileCommand";
import { RelativeEsmImportSpecifier } from "@voltis/modules/Container/MapCompilation/RelativeEsmImportSpecifier";

export type BuildCommandOptions = {
    readonly basePath: string;
    readonly outputDirectory: string;
    readonly entryRelativePath: string;
    readonly minify: boolean;
    readonly compileExecutable: boolean;
};

const wrapperRelativePath = "storage/framework/cache/main.compiled.ts";
const dependencyMapRelativePath = "storage/framework/cache/dependency-map.json";
const classRegistryRelativePath = "storage/framework/cache/class-registry.generated.ts";

/**
 * Implements the `voltis build` subcommand.
 *
 * Produces a deployable bundle by:
 *
 * 1. Running `voltis compile` to refresh the dependency-map JSON and the
 *    generated class registry under `storage/framework/cache/`.
 * 2. Writing a small wrapper entry (`main.compiled.ts`) that installs the
 *    compiled artefacts via `setCompiledArtefacts(...)` before importing the
 *    user's real `main.ts`. The wrapper exists purely so the user's `main.ts`
 *    stays untouched and their dev workflow (`bun run main.ts`) is byte-for-
 *    byte unchanged.
 * 3. Spawning `bun build` against the wrapper. The bundler follows static
 *    imports through the registry and inlines every userland class plus the
 *    framework into the output bundle.
 */
export class BuildCommand
{
    public async run(buildCommandOptions: BuildCommandOptions): Promise<void>
    {
        console.log(`[voltis build] Starting production build for '${buildCommandOptions.basePath}'`);

        const compileCommand = new CompileCommand();
        await compileCommand.run({ basePath: buildCommandOptions.basePath });

        const wrapperAbsolutePath = await this.writeWrapperEntry(
            buildCommandOptions.basePath,
            buildCommandOptions.entryRelativePath
        );

        const outputDirectoryAbsolutePath = resolvePath(
            buildCommandOptions.basePath,
            buildCommandOptions.outputDirectory
        );

        await mkdir(outputDirectoryAbsolutePath, { recursive: true });

        const bunBuildArguments = this.composeBunBuildArguments(
            wrapperAbsolutePath,
            outputDirectoryAbsolutePath,
            buildCommandOptions
        );

        console.log(`[voltis build] Spawning: bun ${bunBuildArguments.join(" ")}`);

        const bunBuildProcess = Bun.spawn(["bun", ...bunBuildArguments], {
            cwd: buildCommandOptions.basePath,
            stdout: "inherit",
            stderr: "inherit",
        });

        const exitCode = await bunBuildProcess.exited;

        if (exitCode !== 0)
        {
            throw new Error(`bun build exited with code ${exitCode}.`);
        }

        console.log(`[voltis build] Build complete. Output at '${outputDirectoryAbsolutePath}'.`);

        if (buildCommandOptions.compileExecutable)
        {
            console.log(
                "[voltis build] Note: --compile (single-executable output) is experimental in this " +
                "release. Verify the produced binary against your deployment target before relying on it."
            );
        }
    }

    private async writeWrapperEntry(basePath: string, entryRelativePath: string): Promise<string>
    {
        const wrapperAbsolutePath = resolvePath(basePath, wrapperRelativePath);
        const wrapperFileText = this.buildWrapperFileText(basePath, entryRelativePath);

        await mkdir(dirnamePath(wrapperAbsolutePath), { recursive: true });
        await Bun.write(wrapperAbsolutePath, wrapperFileText);

        return wrapperAbsolutePath;
    }

    private buildWrapperFileText(basePath: string, entryRelativePath: string): string
    {
        // All import specifiers in the wrapper are derived from the three
        // path constants above so a change to any file's location only
        // needs to be made in one place. Relative paths use
        // {@link RelativeEsmImportSpecifier} for cross-platform normalisation
        // and `.ts` stripping.
        const wrapperDirectory = dirnamePath(wrapperRelativePath);

        const dependencyMapImportPath = RelativeEsmImportSpecifier.fromDirectoryToTarget(
            wrapperDirectory,
            dependencyMapRelativePath
        );
        const classRegistryImportPath = RelativeEsmImportSpecifier.fromDirectoryToTarget(
            wrapperDirectory,
            classRegistryRelativePath
        );
        const entryImportPath = RelativeEsmImportSpecifier.fromDirectoryToTarget(
            wrapperDirectory,
            entryRelativePath
        );

        // Embed the absolute app root path so Application never has to walk
        // the filesystem — `import.meta.dir` in a bundle resolves to the
        // output directory (e.g. `dist/`), not the project root.
        const embeddedBasePath = JSON.stringify(basePath);

        return [
            "// AUTO-GENERATED by `voltis build`.",
            "// This wrapper installs the compiled class registry and dependency map",
            "// before delegating to the user's real entry file. Re-run `voltis build`",
            "// to regenerate it.",
            "",
            "/* eslint-disable */",
            "",
            `import dependencyMapPayload from ${JSON.stringify(dependencyMapImportPath)};`,
            `import { compiledClassRegistry } from ${JSON.stringify(classRegistryImportPath)};`,
            'import { setCompiledArtefacts } from "voltis/system";',
            "",
            "setCompiledArtefacts({",
            "    classRegistry: compiledClassRegistry,",
            "    dependencyMapPayload: dependencyMapPayload as any,",
            `    applicationBasePath: ${embeddedBasePath},`,
            "});",
            "",
            `await import(${JSON.stringify(entryImportPath)});`,
            "",
        ].join("\n");
    }

    private composeBunBuildArguments(
        wrapperAbsolutePath: string,
        outputDirectoryAbsolutePath: string,
        buildCommandOptions: BuildCommandOptions
    ): readonly string[]
    {
        const bunBuildArguments: string[] = [
            "build",
            wrapperAbsolutePath,
            "--target=bun",
        ];

        if (buildCommandOptions.compileExecutable)
        {
            bunBuildArguments.push("--compile");
            // `--compile` produces a single executable named after the entry
            // file unless `--outfile` is supplied. Use a stable name under the
            // requested output directory so the resulting binary is easy to
            // discover regardless of what the wrapper file ends up named.
            bunBuildArguments.push("--outfile", resolvePath(outputDirectoryAbsolutePath, "app"));
        }
        else
        {
            bunBuildArguments.push("--outdir", outputDirectoryAbsolutePath);
        }

        if (buildCommandOptions.minify)
        {
            bunBuildArguments.push("--minify");
        }

        // `--external` and similar pass-through flags are intentionally omitted
        // for the MVP — see `voltis build` documentation for the full list of
        // currently-supported options. Userland that needs raw `bun build`
        // flags can call `bun build` directly until the CLI gains pass-through
        // arg support.
        return bunBuildArguments;
    }
}

// TODO: support `--entry <file>` once main.ts naming becomes configurable per
// project. For now the build command pins the entry to a relative path
// supplied by the dispatcher (which defaults to `main.ts`).

// TODO (VOLT-228): route signatures of class-name collisions ("Ambiguous class name") via
// findClassKeyForConstructor through a structured warning channel during
// build, rather than only surfacing at runtime.
