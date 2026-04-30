import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";

/**
 * Base class for framework modules that expose injectable services to userland.
 *
 * A {@link FrameworkModule} is not a userland {@link Module}: it is a framework-internal
 * component that registers framework-owned services (factories, request-scoped resources,
 * transients) on the service container so that userland classes can declare them as
 * constructor or method parameters and have them auto-injected.
 *
 * ## Registration pattern
 *
 * Override `register` and call `container.registerFrameworkSingleton`,
 * `container.registerFrameworkSingletonFactory`, `container.registerFrameworkTransientFactory`,
 * or `container.registerFrameworkRequestScopedFactory` — one call per injectable service.
 *
 * Always pass an explicit `typeName` string literal matching the TypeScript class name
 * that userland declares in type annotations. This is required for minification-safe
 * resolution in production bundles.
 *
 * ## Placement rule
 *
 * Each top-level framework module directory that exposes injectable services gets exactly
 * one `*FrameworkModule.ts` file at its root (e.g. `Database/DatabaseFrameworkModule.ts`).
 * Sub-folders (e.g. `Database/QueryBuilder/`) do not get their own framework module files
 * — all registrations live in the single top-level file for that module.
 *
 * ## Wiring
 *
 * Framework module instances are collected in `src/modules/System/FrameworkModules.ts`.
 * {@link Application} imports that array and passes it to the kernel, which calls
 * `register` on each one after `registerFrameworkSingletons` and before userland
 * module registration. No auto-discovery is performed — adding a new framework module
 * only requires adding its instance to the `frameworkModules` array in that file.
 *
 * ## Not a public API
 *
 * This class is internal to the framework. Do not export it from any `main.ts` barrel.
 * Framework module classes import it via `@voltis/modules/System/FrameworkModule`.
 */
export abstract class FrameworkModule
{
    public abstract register(container: ServiceContainer): void;
}
