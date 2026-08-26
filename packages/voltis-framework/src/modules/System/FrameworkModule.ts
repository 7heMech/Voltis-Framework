import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ShutdownBudget } from "@voltis/modules/System/Shutdown/ShutdownBudget";

/**
 * Base class for framework modules that expose injectable services to userland.
 *
 * A {@link FrameworkModule} is not a userland {@link Module}: it is a framework-internal
 * component that registers framework-owned services (factories, request-scoped resources,
 * transients) on the service container so that userland classes can declare them as
 * constructor or method parameters and have them auto-injected.
 *
 * ## Lifecycle
 *
 * Across the whole module set the kernel runs TWO FULL PASSES, not an
 * interleaved one: every module's {@link register} runs first, then — only
 * once all of them have registered — every module's {@link boot}. It is never
 * register-A → boot-A → register-B. So any `boot()` may assume every other
 * framework module has already registered, regardless of its slot in
 * `FrameworkModules.ts`; array position affects register-vs-register and
 * boot-vs-boot sequencing only, never register-vs-boot.
 *
 * The two hooks, and what each may rely on:
 *
 *  1. {@link register} — wire injectable services on the container. Called **after**
 *     the validated env tree and userland `config/*.ts` files have been merged into
 *     the global config tree (both happen during `ConfigBootstrapper.bootstrap()`,
 *     well before the system kernel constructs), so this hook MAY read
 *     `config(...)` / `config.getOrFail(...)` for any value supplied by those
 *     sources. The typical pattern is: validate the keys the module relies on,
 *     then construct services against the typed config shape.
 *
 *     What is **not** yet available at register time: contributions from userland
 *     `<Name>Module.config()` hooks. Those are collected between `register` and
 *     `boot`. Framework-owned namespaces (`hashing.*`, `validation.*`, etc.) live
 *     in userland `config/*.ts` files rather than module `config()` hooks, so in
 *     practice this asymmetry doesn't bite framework-module work — but it's the
 *     reason `boot` exists as a second hook.
 *
 *  2. {@link boot} — optional one-shot setup that runs **after every config source
 *     has been merged**, including userland `Module.config()` contributions. The
 *     right place for work that depends on the fully-assembled tree (e.g. the
 *     Hashing module's calibration step keys off a userland-overridable flag),
 *     and the right place to fail loudly if a critical key the framework module
 *     needs is missing — the developer sees a clean boot error rather than a
 *     deferred `ConfigKeyMissingError` thrown the first time a framework
 *     primitive is used. The default implementation is a no-op.
 *
 * Userland modules then register and boot afterwards.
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

    /**
     * Optional one-shot setup that runs after every config source has been
     * merged into the global tree (env + userland `config/*.ts` + userland
     * `Module.config()` contributions). Override to validate required config
     * keys that only become available at this stage (anything contributed by a
     * userland `Module.config()` hook), pre-resolve expensive lookups, or fail
     * boot loudly when the module's contract isn't satisfied. Default is a
     * no-op so existing modules that don't need post-config setup are
     * unaffected.
     */
    public boot(_container: ServiceContainer): void | Promise<void>
    {
        // Default: no post-config work needed.
    }

    /**
     * Optional teardown that runs during graceful shutdown, in REVERSE
     * registration order (last registered, first shut down) and AFTER every
     * userland module's `shutdown()` — so app modules can still use
     * framework services during their own teardown. By the time this runs,
     * the HTTP listener has stopped and in-flight requests have drained —
     * though a handler that ignored its abort signal may still be running
     * (the drain logs how many it abandoned).
     *
     * Override to release the resources this module owns: close connection
     * pools, stop workers, cancel timers, flush buffers. Hooks are
     * continue-on-error — a throwing hook is logged and recorded, and the
     * remaining modules still tear down. The logger is closed by the
     * shutdown coordinator AFTER all hooks, so this hook may `log()`
     * freely — and the Logging module must never close the logger here.
     * Default is a no-op; like `boot()`, every framework module declares an
     * explicit override so the seam stays visible.
     *
     * `shutdownBudget` is the run's live remaining allowance of the
     * overall shutdown ceiling (`app.shutdown.timeoutMs`). A hook that
     * WAITS on anything — a drain grace, a worker join — must size its
     * wait against `remainingMs()` so it can never be the step the
     * watchdog names; a hook that only releases resources ignores it.
     * Optional because direct callers (tests) may shut a module down
     * with no shutdown run in flight.
     */
    public shutdown(_container: ServiceContainer, _shutdownBudget?: ShutdownBudget): void | Promise<void>
    {
        // Default: no teardown work needed.
    }
}
