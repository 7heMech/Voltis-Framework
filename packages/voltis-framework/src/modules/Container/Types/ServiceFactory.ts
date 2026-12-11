import type { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ServiceToken } from "#voltis/modules/Container/Types/ServiceToken";

/**
 * A scoped view of the container passed to user-defined factory functions.
 *
 * The factory receives a scoped resolve helper (preferred) plus the underlying container
 * (escape hatch). The helper automatically threads the active request-scoped instance
 * store, so resolving another request-scoped service from inside a factory "just works"
 * when the factory is invoked during an HTTP request — unless the factory is building a
 * singleton, or runs below one: there a request-scoped resolve throws
 * `CaptiveResolutionError`, during construction and through any lazy resolver the
 * factory hands out, since the singleton would keep the instance past its request.
 *
 * Whether `requestScopedInstanceStore` is defined is determined by the top-level
 * `container.resolve(...)` call that triggered the factory, not by the factory's own
 * lifetime. If the caller passed a store as the second argument, it's forwarded here
 * (regardless of whether the factory is transient, singleton, or request-scoped). If the
 * caller didn't pass one — for example during module `boot()` or any plain
 * `container.resolve(token)` call — this is `undefined`.
 */
export type FactoryResolutionContext = {

    /**
     * Resolve a dependency, automatically threading the active request-scoped instance
     * store. This is the preferred API for factories that combine DI-resolved dependencies
     * with user-supplied primitives (the reason factory bindings exist).
     */
    readonly resolve: <InstanceType>(token: ServiceToken<InstanceType>) => Promise<InstanceType>;

    /**
     * The underlying ServiceContainer. Use this only when you need the full container API
     * beyond what `resolve` offers (e.g. `container.has(...)`). Registering new bindings
     * (`container.bind(...)`, `container.bindFactory(...)`, etc.) from inside a factory
     * throws at runtime — factories are for construction, not configuration.
     */
    readonly container: ServiceContainer;

    /**
     * The active request-scoped instance store when the factory is invoked during an HTTP
     * request, otherwise `undefined`. Most factories should prefer `context.resolve(...)`,
     * which threads this store automatically; the raw handle is exposed for advanced uses
     * that need to pass the store to other APIs.
     */
    readonly requestScopedInstanceStore: RequestScopedInstanceStore | undefined;
};

/**
 * A user-defined factory function that produces an instance of a bound service.
 *
 * Factory bindings are the escape hatch for constructing services the container cannot
 * build automatically — most commonly classes whose constructors take a mix of
 * DI-injectable dependencies and primitive configuration values.
 *
 * The factory may return the instance synchronously or asynchronously; the container
 * awaits the result uniformly. The factory must NOT register new bindings on the
 * container during its execution — doing so throws at runtime. Factories are for
 * construction, not configuration.
 *
 * Example:
 *
 *   container.bindFactorySingleton("DatabaseConnection", async (context) => {
 *       const config = await context.resolve(ConfigService);
 *       return new DatabaseConnection(config.databaseUrl, config.poolSize);
 *   });
 */
export type ServiceFactory<InstanceType = unknown> = (
    context: FactoryResolutionContext
) => InstanceType | Promise<InstanceType>;
