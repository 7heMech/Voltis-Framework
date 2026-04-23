import { fileURLToPath } from "node:url";
import { DependencyMapCompiler } from "@voltis/modules/Container/MapCompilation/DependencyMapCompiler";
import type { CompiledDependencyMapArtefacts } from "@voltis/modules/Container/MapCompilation/DependencyMapCompiler";

// Resolve the fixture path from this helper's own file location so tests work regardless of
// the `bun test` invocation cwd (workspace root, package root, or anywhere else).
const fixtureUserlandAbsolutePath = fileURLToPath(
    new URL("../../../Container/tests/fixtures/userland", import.meta.url)
);

export function fixtureUserlandBasePath(): string
{
    return fixtureUserlandAbsolutePath;
}

export async function buildFixtureDependencyMap(
    options: { readonly useCache?: boolean } = {}
): Promise<CompiledDependencyMapArtefacts>
{
    const dependencyMapCompiler = new DependencyMapCompiler();

    return dependencyMapCompiler.compile({
        basePath: fixtureUserlandBasePath(),
        useCache: options.useCache ?? false,
    });
}
