/**
 * Canonical definition of what counts as a userland module file.
 *
 * Both `ModuleDiscoverer` (which scans the filesystem at dev time) and
 * `ClassRegistryEmitter` (which decides which classes belong in the
 * `moduleEntries` list of the compiled registry) must agree on this
 * pattern. Keeping them in one place ensures a change to the module file
 * layout only needs to be made once.
 *
 * Pattern: `modules/<ModuleName>/<AnyName>Module.ts` — exactly one path
 * segment under `modules/`, followed by a filename that ends with `Module.ts`.
 * This is the regex equivalent of the `userlandModuleFileGlob` below.
 */
export const userlandModuleFilePattern = /^modules\/[^/]+\/[^/]+Module\.ts$/;

/**
 * The Bun.Glob-compatible glob string equivalent of `userlandModuleFilePattern`.
 * Used by `ModuleDiscoverer` to scan the filesystem for userland module entry files.
 */
export const userlandModuleFileGlob = "modules/*/*Module.ts";
