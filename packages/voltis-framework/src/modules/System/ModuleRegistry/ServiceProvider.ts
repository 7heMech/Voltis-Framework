import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";

/**
 * Base class for userland service providers.
 *
 * A {@link ServiceProvider} groups related container bindings (and optional
 * post-registration work) into a named, self-contained class. Providers are
 * registered by a module via `this.registerServiceProviders(...)` inside
 * `Module.register()` and booted via `this.bootServiceProviders(...)` inside
 * `Module.boot()`.
 *
 * ## `register()` contract
 *
 * Use `register()` for bindings only: `container.bind(...)`, `container.singleton(...)`,
 * `container.bindFactory(...)`, etc. Do **not** call `container.resolve()` here —
 * other modules may not have finished registering their bindings yet.
 *
 * ## `boot()` contract
 *
 * `boot()` runs after every module has completed `register()`, so the full
 * binding graph is available. Safe to call `container.resolve()` or perform any
 * post-registration setup. Override only when needed — the default implementation
 * is a no-op. Event listeners are not registered here: they belong in the module's
 * `events()` hook, and registration closes before any `boot()` runs.
 */
export abstract class ServiceProvider
{
    public abstract register(container: ServiceContainer): void;

    public boot(container: ServiceContainer): void | Promise<void>
    {
        void container;
    }
}
