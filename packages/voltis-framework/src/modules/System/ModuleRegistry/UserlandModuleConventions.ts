/**
 * Canonical definition of what counts as a userland module file.
 *
 * Both `ModuleDiscoverer` (which scans the filesystem at dev time) and
 * `ClassRegistryEmitter` (which decides which classes belong in the
 * `moduleEntries` list of the compiled registry) must agree on this
 * pattern. Keeping them in one place ensures a change to the module file
 * layout only needs to be made once.
 *
 * Pattern: `modules/<ModuleName>/<Prefix>Module.ts` — exactly one path
 * segment under `modules/`, then a basename where **at least one character**
 * precedes the literal `Module.ts` suffix. A file named exactly `Module.ts`
 * is invalid userland layout (it collides conceptually with the framework
 * `Module` base class name and is never matched here).
 *
 * The glob below is the Bun.Glob equivalent of `userlandModuleFilePattern`
 * (`?` forces one character before `*Module.ts`; a bare `*Module.ts` glob
 * would incorrectly admit `Module.ts` because `*` may match empty).
 */
export const userlandModuleFilePattern = /^modules\/[^/]+\/[^/]+Module\.ts$/;

/**
 * The Bun.Glob-compatible glob string equivalent of `userlandModuleFilePattern`.
 * Used by `ModuleDiscoverer` to scan the filesystem for userland module entry files.
 */
export const userlandModuleFileGlob = "modules/*/?*Module.ts";
