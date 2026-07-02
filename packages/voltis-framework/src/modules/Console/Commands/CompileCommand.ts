import { DependencyMapCompiler } from "@voltis/modules/Container/MapCompilation/DependencyMapCompiler";

export type CompileCommandOptions = {
    readonly basePath: string;
};

/**
 * Implements the `voltis compile` subcommand.
 *
 * Runs the dependency-map compiler with class-registry emission enabled, so
 * the user's `storage/framework/cache/` directory ends up containing both the
 * dependency-map JSON and the generated TypeScript class registry. These are
 * the two artefacts that `voltis build` later embeds into the production
 * bundle, but the compile step is exposed on its own as well so userland
 * tooling (CI checks, pre-commit hooks, IDE integrations) can produce the
 * artefacts without bundling.
 */
export class CompileCommand
{
    public async run(compileCommandOptions: CompileCommandOptions): Promise<void>
    {
        console.log(`[voltis compile] Compiling dependency map for '${compileCommandOptions.basePath}'...`);

        const dependencyMapCompiler = new DependencyMapCompiler();
        const compiledArtefacts = await dependencyMapCompiler.compile({
            basePath: compileCommandOptions.basePath,
            emitClassRegistry: true,
        });

        console.log(
            `[voltis compile] Compiled dependency map with ${compiledArtefacts.dependencyMap.size} classes.`
        );
        console.log(`[voltis compile] Wrote storage/framework/cache/dependency-map.json`);
        console.log(`[voltis compile] Wrote storage/framework/cache/class-registry.generated.ts`);
    }
}
