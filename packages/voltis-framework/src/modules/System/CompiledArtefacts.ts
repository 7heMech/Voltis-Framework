import type { DependencyMapCacheFile } from "@voltis/modules/Container/Cache/DependencyMapCacheEntry";
import type { CommandManifestFile } from "@voltis/modules/Console/Manifest/CommandManifestEntry";
import type { CompiledClassRegistry } from "@voltis/modules/Container/Types/CompiledClassRegistry";

/**
 * The full set of artefacts a `voltis build` wrapper installs before the
 * user's `main.ts` runs.
 *
 * - `classRegistry` carries the static class constructors and module entry
 *   constructors so the framework never has to call `import(path)` or rely on
 *   `Function.prototype.name` at runtime.
 * - `dependencyMapPayload` is the contents of `dependency-map.json` embedded
 *   into the bundle (typically via `import json from "./dependency-map.json"`).
 *   The framework deserialises it into the in-memory `DependencyMap` shape
 *   that the rest of the container expects.
 * - `applicationBasePath` is the absolute path of the app root that was
 *   current when `voltis build` ran. Embedding it means the `Application`
 *   constructor never has to walk the filesystem to find `env.schema.ts` and
 *   `config/` — the path is always exact, even when `import.meta.dir` in the
 *   compiled bundle resolves to the output directory (e.g. `dist/`).
 * - `commandManifestPayload` is the contents of `command-manifest.json`
 *   embedded the same way, so `bun dist/main.compiled.js <command>` can
 *   resolve userland commands with no filesystem scan — the manifest names
 *   map to class keys, and class keys resolve through the registry by
 *   identity. Optional so wrappers produced by older builds stay valid.
 */
export type CompiledArtefacts = {
    readonly classRegistry: CompiledClassRegistry;
    readonly dependencyMapPayload: DependencyMapCacheFile;
    readonly applicationBasePath: string;
    readonly commandManifestPayload?: CommandManifestFile;
};

/**
 * Deliberately module-scoped, NOT a `GlobalServiceSlot`
 * (`Container/GlobalSlots`): the wrapper entry that installs the
 * artefacts and every framework reader live inside the same bundle by
 * construction, so cross-copy sharing buys nothing here — and the
 * write-once guard below depends on exactly this per-copy state, which
 * a rebindable, process-global slot would weaken.
 */
let installedCompiledArtefacts: CompiledArtefacts | null = null;

/**
 * Install the compiled artefacts for the current process.
 *
 * Called exactly once by the `main.compiled.ts` wrapper that `voltis build`
 * generates. Calling it twice indicates a wiring bug — a wrapper installed
 * twice, or a user calling this directly — and is rejected so the misuse
 * surfaces at the call site rather than silently swapping the registry under
 * a running framework.
 */
export function setCompiledArtefacts(compiledArtefacts: CompiledArtefacts): void
{
    if (installedCompiledArtefacts !== null)
    {
        throw new Error(
            "Compiled artefacts have already been installed for this process. " +
            "setCompiledArtefacts() must only be called once, from the build-time wrapper entry."
        );
    }

    installedCompiledArtefacts = compiledArtefacts;
}

export function getCompiledArtefacts(): CompiledArtefacts | null
{
    return installedCompiledArtefacts;
}

/**
 * Test-only reset hook. Exposed so framework tests can clear the module-level
 * state between runs without using a global fallback. Userland code should
 * never call this.
 */
export function resetCompiledArtefactsForTesting(): void
{
    installedCompiledArtefacts = null;
}
