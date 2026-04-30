/**
 * Canonical definition of what counts as a userland module file.
 *
 * Both `ModuleDiscoverer` (which scans the filesystem at dev time) and
 * `ClassRegistryEmitter` (which decides which classes belong in the
 * `moduleEntries` list of the compiled registry) must agree on this
 * pattern. Keeping them in one place ensures a change to the module file
 * layout only needs to be made once.
 *
 * Two locations are supported:
 *
 *   1. `modules/<ModuleName>/<Prefix>Module.ts` — the standard module location,
 *      exactly one path segment under `modules/`, then a basename where at least
 *      one character precedes the literal `Module.ts` suffix.
 *
 *   2. `shared/<Prefix>Module.ts` — the shared module location, a `*Module.ts`
 *      file placed directly inside the top-level `shared/` folder (no intermediate
 *      directory). This is where cross-cutting modules such as `SharedModule` live
 *      alongside the shared domain base classes they own.
 *
 * A file named exactly `Module.ts` is invalid in either location (it collides
 * conceptually with the framework `Module` base class name and is never matched).
 */
export const userlandModuleFilePattern = /^(?:modules\/[^/]+\/[^/]+|shared\/[^/]+)Module\.ts$/;

/**
 * The Bun.Glob-compatible glob string for standard feature modules.
 * Used by `ModuleDiscoverer` to scan `modules/` for userland module entry files.
 */
export const userlandModuleFileGlob = "modules/*/?*Module.ts";

/**
 * The Bun.Glob-compatible glob string for the top-level shared module.
 * Used by `ModuleDiscoverer` alongside `userlandModuleFileGlob` to also
 * discover `*Module.ts` files placed directly inside `shared/`.
 */
export const userlandSharedModuleFileGlob = "shared/?*Module.ts";
