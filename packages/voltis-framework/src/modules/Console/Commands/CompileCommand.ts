import { Command } from "@voltis/modules/Console/Command";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";
import { DependencyMapCompiler } from "@voltis/modules/Container/MapCompilation/DependencyMapCompiler";

/**
 * Implements the `voltis compile` subcommand.
 *
 * Runs the dependency-map compiler with class-registry emission
 * enabled, so the user's `storage/framework/cache/` directory ends up
 * containing both the dependency-map JSON and the generated TypeScript
 * class registry. These are the artefacts that `voltis build` later
 * embeds into the production bundle, but the compile step is exposed
 * on its own as well so userland tooling (CI checks, pre-commit hooks,
 * IDE integrations) can produce the artefacts without bundling.
 *
 * Bootless tier: runs without a booted application — compiling is what
 * makes booting from compiled artefacts possible in the first place.
 */
export class CompileCommand extends Command
{
    public static override readonly displayName: string = "CompileCommand";

    public static readonly signature = defineSignature("compile");

    public static readonly description =
        "Generate dependency-map.json + class-registry.generated.ts under storage/framework/cache/.";

    public async handle(): Promise<number>
    {
        this.io.info(`Compiling dependency map for '${this.context.basePath}'...`);

        const dependencyMapCompiler = new DependencyMapCompiler();
        const compiledArtefacts = await dependencyMapCompiler.compile({
            basePath: this.context.basePath,
            emitClassRegistry: true,
        });

        this.io.info(`Compiled dependency map with ${compiledArtefacts.dependencyMap.size} classes.`);
        this.io.comment("Wrote storage/framework/cache/dependency-map.json");
        this.io.comment("Wrote storage/framework/cache/class-registry.generated.ts");

        return this.succeed();
    }
}
