import { mkdir } from "node:fs/promises";
import { dirname as dirnamePath, resolve as resolvePath } from "node:path";

import { Command } from "#voltis/modules/Console/Command";
import type { Input } from "#voltis/modules/Console/Input/Input";
import { CommandManifestCompiler } from "#voltis/modules/Console/Manifest/CommandManifestCompiler";
import { defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";
import { DependencyMapCompiler } from "#voltis/modules/Container/MapCompilation/DependencyMapCompiler";
import { RelativeEsmImportSpecifier } from "#voltis/modules/Container/MapCompilation/RelativeEsmImportSpecifier";
import { ViteProject } from "#voltis/modules/View/Vite/ViteProject";

const defaultEntryRelativePath = "main.ts";
const wrapperRelativePath = "storage/framework/cache/main.compiled.ts";
const dependencyMapRelativePath = "storage/framework/cache/dependency-map.json";
const classRegistryRelativePath = "storage/framework/cache/class-registry.generated.ts";
const commandManifestRelativePath = "storage/framework/cache/command-manifest.json";

/**
 * Console-only UX libraries stay OUT of the production bundle: they
 * are dynamically imported behind ConsoleIo's degradation paths, so a
 * bundle that never decorates never needs them — and interactive prod
 * sessions simply install node_modules. Chalk is deliberately absent:
 * it is a framework-wide dependency (Logging) and bundles normally.
 */
const externalConsolePackages: readonly string[] = [
    "@clack/prompts",
    "figlet",
    "ora",
    "cli-spinners",
    "cli-progress",
    "listr2",
];

/**
 * Implements the `voltis build` subcommand.
 *
 * Produces a deployable bundle by:
 *
 * 1. Building the front end, when the application has one: an
 *    application whose root holds a Vite config file has `vite build`
 *    run first, minified or not as `--minify` says, which writes
 *    `public/build/`. A front end that fails to build fails the
 *    command before anything of the backend is compiled.
 * 2. Compiling the dependency-map JSON and the generated class
 *    registry under `storage/framework/cache/`.
 * 3. Writing a small wrapper entry (`main.compiled.ts`) that installs
 *    the compiled artefacts via `setCompiledArtefacts(...)` before
 *    importing the user's real `main.ts`. The wrapper exists purely so
 *    the user's `main.ts` stays untouched and their dev workflow
 *    (`bun run main.ts`) is byte-for-byte unchanged.
 * 4. Spawning `bun build` against the wrapper. The bundler follows
 *    static imports through the registry and inlines every userland
 *    class plus the framework into the output bundle.
 *
 * Every path and command line it prints is sanitised first: a folder
 * name is text from outside the process, and may hold anything.
 *
 * Bootless tier: runs without a booted application (and without a
 * valid `.env`) so CI images can build before any runtime secrets
 * exist.
 */
export class BuildCommand extends Command
{
    public static override readonly displayName: string = "BuildCommand";

    public static readonly signature = defineSignature("build")
        .flag("minify", { description: "Minify the output bundle." })
        .flag("compile", { description: "Produce a single self-contained executable (experimental)." })
        .option("outdir", { default: "dist", description: "Output directory." });

    public static readonly description = "Compile artefacts and bundle the application for production.";

    public async handle(input: Input<typeof BuildCommand.signature>): Promise<number>
    {
        const basePath = this.context.basePath;

        this.io.info(`Starting production build for '${this.io.sanitise(basePath)}'`);

        await this.buildFrontEnd(basePath, input.option("minify"));
        await this.compileArtefacts(basePath);

        const wrapperAbsolutePath = await this.writeWrapperEntry(basePath, defaultEntryRelativePath);
        const outputDirectoryAbsolutePath = resolvePath(basePath, input.option("outdir"));

        await mkdir(outputDirectoryAbsolutePath, { recursive: true });

        const bunBuildArguments = this.composeBunBuildArguments(
            wrapperAbsolutePath,
            outputDirectoryAbsolutePath,
            input.option("minify"),
            input.option("compile")
        );

        this.io.comment(`Spawning: bun ${this.io.sanitise(bunBuildArguments.join(" "))}`);

        const bunBuildProcess = Bun.spawn(["bun", ...bunBuildArguments], {
            cwd: basePath,
            stdout: "inherit",
            stderr: "inherit",
        });

        const buildExitCode = await bunBuildProcess.exited;

        if (buildExitCode !== 0)
        {
            this.fail(`bun build exited with code ${buildExitCode}.`);
        }

        this.io.success(`Build complete. Output at '${this.io.sanitise(outputDirectoryAbsolutePath)}'.`);

        if (input.option("compile"))
        {
            this.io.warn(
                "--compile (single-executable output) is experimental in this release. " +
                "Verify the produced binary against your deployment target before relying on it."
            );
        }

        return this.succeed();
    }

    /**
     * Run `vite build` for an application that has a front end. For one
     * that has none, such as an application that serves only an API,
     * print a line saying there is no front end to build. Vite's own
     * output goes straight to the terminal. The backend is built only
     * when this returns: a failed front-end build ends the command here.
     */
    private async buildFrontEnd(basePath: string, minify: boolean): Promise<void>
    {
        const viteProject = ViteProject.at(basePath);

        if (viteProject === null)
        {
            this.io.comment(
                "No Vite config file (vite.config.ts) in the application's root, so there is no front end to build."
            );

            return;
        }

        const viteBuildCommandLine = viteProject.buildCommandLine({ minify: minify });

        if (viteBuildCommandLine === null)
        {
            this.fail(
                `The application has a Vite config file ('${this.io.sanitise(viteProject.configFile)}'), ` +
                ViteProject.NOT_INSTALLED_ADVICE
            );
        }

        this.io.info(`Building the front end with Vite ('${this.io.sanitise(viteProject.configFile)}')...`);
        this.io.comment(`Spawning: ${this.io.sanitise(viteBuildCommandLine.join(" "))}`);

        const viteBuildProcess = Bun.spawn([...viteBuildCommandLine], {
            cwd: basePath,
            stdout: "inherit",
            stderr: "inherit",
        });

        const viteBuildExitCode = await viteBuildProcess.exited;

        if (viteBuildExitCode !== 0)
        {
            this.fail(`vite build exited with code ${viteBuildExitCode}. The backend was not built.`);
        }
    }

    private async compileArtefacts(basePath: string): Promise<void>
    {
        this.io.info(`Compiling dependency map for '${this.io.sanitise(basePath)}'...`);

        const dependencyMapCompiler = new DependencyMapCompiler();
        const compiledArtefacts = await dependencyMapCompiler.compile({
            basePath: basePath,
            emitClassRegistry: true,
        });

        this.io.info(`Compiled dependency map with ${compiledArtefacts.dependencyMap.size} classes.`);

        // The command manifest ships as a compiled artefact so the bundle
        // can dispatch userland commands (`bun dist/main.compiled.js
        // some:command`) with no filesystem scan.
        const commandManifest = await new CommandManifestCompiler().compile(basePath);

        this.io.info(`Compiled command manifest with ${commandManifest.allCommands().length} command(s).`);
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
        const commandManifestImportPath = RelativeEsmImportSpecifier.fromDirectoryToTarget(
            wrapperDirectory,
            commandManifestRelativePath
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
            `import commandManifestPayload from ${JSON.stringify(commandManifestImportPath)};`,
            `import { compiledClassRegistry } from ${JSON.stringify(classRegistryImportPath)};`,
            'import { setCompiledArtefacts } from "voltis/system";',
            "",
            "setCompiledArtefacts({",
            "    classRegistry: compiledClassRegistry,",
            "    dependencyMapPayload: dependencyMapPayload as any,",
            "    commandManifestPayload: commandManifestPayload as any,",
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
        minify: boolean,
        compileExecutable: boolean
    ): readonly string[]
    {
        const bunBuildArguments: string[] = [
            "build",
            wrapperAbsolutePath,
            "--target=bun",
        ];

        for (const externalPackage of externalConsolePackages)
        {
            bunBuildArguments.push("--external", externalPackage);
        }

        if (compileExecutable)
        {
            bunBuildArguments.push("--compile");
            // The executable still loads `env.schema.ts` and `config/*.ts`
            // from disk as it boots. Those files import the framework by
            // its package name and the application by its tsconfig paths,
            // and an executable reads neither `package.json` nor
            // `tsconfig.json` when it runs unless it is built to.
            bunBuildArguments.push("--compile-autoload-package-json", "--compile-autoload-tsconfig");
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

        if (minify)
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
// project. For now the build command pins the entry to `main.ts`.

// TODO (VOLT-228): route signatures of class-name collisions ("Ambiguous class name") via
// findClassKeyForConstructor through a structured warning channel during
// build, rather than only surfacing at runtime.
