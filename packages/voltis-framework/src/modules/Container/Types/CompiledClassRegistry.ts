import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";

/**
 * A single userland *Module.ts entry surfaced by the compiled class registry.
 *
 * The bundled framework consults this list at boot time instead of scanning the
 * filesystem with `Bun.Glob`. `sourceFilePath` is preserved verbatim so error
 * messages and module-key derivation continue to match the dev-time discovery
 * format (e.g. `modules/Calendar/CalendarModule.ts`).
 *
 * `candidateModuleConstructors` is the list of every class exported from that
 * source file. The actual Module subclass is selected at boot time by walking
 * each candidate's prototype chain — the same selection mechanism the dev-time
 * `ModuleLoader.findModuleClassExport` uses on `Object.values(importedModule)`.
 * This keeps prod selection structural (inheritance-based) rather than
 * lexical (filename-based), so userland module class names are not required
 * to match their containing filename and inherited module hierarchies
 * (e.g. `class CalendarModule extends BaseModule extends Module`) work
 * identically in both environments.
 */
export type CompiledModuleEntry = {
    readonly sourceFilePath: string;
    readonly candidateModuleConstructors: readonly ServiceConstructor[];
};

/**
 * The runtime artefact produced by `voltis compile` and consumed by the
 * service container in bundled production builds.
 *
 * - `byClassKey` lets `DependencyResolver.loadConstructorForClassKey` resolve a
 *   class without `await import(absolutePath)` — eliminating the only dynamic
 *   import in the resolver and giving the bundler a complete static graph.
 * - `byConstructor` lets `DependencyResolver.findClassKeyForConstructor` look
 *   up a class's canonical key by identity rather than by `Function.prototype.name`,
 *   which is the critical step that makes the resolver minification-safe.
 * - `moduleEntries` lets `ModuleDiscoverer` and `ModuleLoader` skip the
 *   filesystem entirely.
 *
 * The registry is optional. When absent (i.e. dev mode running `bun run main.ts`),
 * the framework transparently falls back to filesystem scanning, dynamic
 * imports, and `.name`-based lookups.
 */
export type CompiledClassRegistry = {
    readonly byClassKey: ReadonlyMap<string, ServiceConstructor>;
    readonly byConstructor: ReadonlyMap<ServiceConstructor, string>;
    readonly moduleEntries: readonly CompiledModuleEntry[];
};
