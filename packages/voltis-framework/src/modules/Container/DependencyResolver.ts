import { isAbsolute as isAbsolutePath, relative as relativePath, resolve as resolvePath } from "node:path";
import type { BindingRegistry } from "#voltis/modules/Container/BindingRegistry";
import type { FrameworkFactoryRegistrationBook } from "#voltis/modules/Container/FrameworkFactoryRegistrationBook";
import type { FrameworkFactoryEntry } from "#voltis/modules/Container/FrameworkFactoryRegistry";
import { RequestScopedResolutionWithoutStoreError } from "#voltis/modules/Container/Errors/RequestScopedResolutionWithoutStoreError";
import type { FrameworkInstanceRegistry } from "#voltis/modules/Container/FrameworkInstanceRegistry";
import type { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { SingletonInstanceStore } from "#voltis/modules/Container/Lifetime/SingletonInstanceStore";
import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import { ResolutionPath } from "#voltis/modules/Container/ResolutionPath";
import type { Binding, FactoryBinding } from "#voltis/modules/Container/Types/Binding";
import { BindingKind } from "#voltis/modules/Container/Types/Binding";
import { ClassExportKind, type ClassMetadata } from "#voltis/modules/Container/Types/ClassMetadata";
import type { CompiledClassRegistry } from "#voltis/modules/Container/Types/CompiledClassRegistry";
import type { DependencyMap } from "#voltis/modules/Container/Types/DependencyMap";
import type { InFlightResolution } from "#voltis/modules/Container/Types/InFlightResolution";
import { Lifetime } from "#voltis/modules/Container/Types/Lifetime";
import type { ParameterMetadata } from "#voltis/modules/Container/Types/ParameterMetadata";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import type { ServiceFactory } from "#voltis/modules/Container/Types/ServiceFactory";
import type { ServiceToken } from "#voltis/modules/Container/Types/ServiceToken";
import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";

/**
 * Callback the DependencyResolver uses to invoke a user-supplied factory.
 *
 * Factories need a scoped view of the container (the `FactoryResolutionContext`) that
 * threads the active request-scoped instance store — so the resolver asks the owning
 * ServiceContainer to run the factory rather than constructing the context itself. This
 * keeps the context-construction logic (and the "bindings are frozen during factory
 * execution" guard) colocated with the container's public bind-API.
 */
export type FactoryRunner = (
    factory: ServiceFactory,
    requestScopedInstanceStore: RequestScopedInstanceStore | undefined,
    resolutionPath: ResolutionPath
) => Promise<unknown>;

export type DependencyResolverOptions = {
    readonly basePath: string;
    readonly bindingRegistry: BindingRegistry;
    readonly frameworkInstanceRegistry: FrameworkInstanceRegistry;
    readonly frameworkFactoryRegistrationBook: FrameworkFactoryRegistrationBook;
    readonly dependencyMap: DependencyMap;
    readonly classNameIndex: ReadonlyMap<string, readonly string[]>;
    readonly singletonInstanceStore: SingletonInstanceStore;
    readonly factoryRunner: FactoryRunner;
    readonly compiledClassRegistry?: CompiledClassRegistry | undefined;
};

export type ResolveOptions = {
    readonly requestScopedInstanceStore?: RequestScopedInstanceStore | undefined;
};

export class DependencyResolver
{
    private readonly basePath: string;
    private readonly bindingRegistry: BindingRegistry;
    private readonly frameworkInstanceRegistry: FrameworkInstanceRegistry;
    private readonly frameworkFactoryRegistrationBook: FrameworkFactoryRegistrationBook;
    private readonly dependencyMap: DependencyMap;
    private readonly classNameIndex: ReadonlyMap<string, readonly string[]>;
    private readonly singletonInstanceStore: SingletonInstanceStore;
    private readonly factoryRunner: FactoryRunner;
    private readonly compiledClassRegistry: CompiledClassRegistry | null;
    private readonly loadedConstructorsByClassKey: Map<string, ServiceConstructor>;
    private readonly inFlightSingletonResolutions: Map<string, InFlightResolution>;
    // Keyed weakly by the request's store, so a settled request's map is
    // collected with its store rather than outliving it here.
    private readonly inFlightRequestScopedResolutions: WeakMap<RequestScopedInstanceStore, Map<string, InFlightResolution>>;

    public constructor(options: DependencyResolverOptions)
    {
        this.basePath = options.basePath;
        this.bindingRegistry = options.bindingRegistry;
        this.frameworkInstanceRegistry = options.frameworkInstanceRegistry;
        this.frameworkFactoryRegistrationBook = options.frameworkFactoryRegistrationBook;
        this.dependencyMap = options.dependencyMap;
        this.classNameIndex = options.classNameIndex;
        this.singletonInstanceStore = options.singletonInstanceStore;
        this.factoryRunner = options.factoryRunner;
        this.compiledClassRegistry = options.compiledClassRegistry ?? null;
        this.loadedConstructorsByClassKey = new Map();
        this.inFlightSingletonResolutions = new Map();
        this.inFlightRequestScopedResolutions = new WeakMap();
    }

    public async resolve<InstanceType>(
        token: ServiceToken<InstanceType>,
        resolveOptions: ResolveOptions = {}
    ): Promise<InstanceType>
    {
        const resolutionPath = ResolutionPath.startResolution();
        const instance = await this.resolveToken(token, resolveOptions, resolutionPath);
        return instance as InstanceType;
    }

    /**
     * Continue a resolution from a position already on its path. Used by
     * `ServiceContainer.runFactory` to build the `context.resolve` helper, which
     * resolves from the factory's own position — without this, each call across a
     * factory boundary would start a fresh path and factory-to-factory cycles would go
     * undetected (stack-overflow on transients, deadlock on singleton and request-scoped
     * registrations via the in-flight promise maps). Every call descends from that
     * position independently, so calls a factory makes together each resolve on a
     * branch of their own.
     */
    public async resolveWithinActiveResolution<InstanceType>(
        token: ServiceToken<InstanceType>,
        resolveOptions: ResolveOptions,
        resolutionPath: ResolutionPath
    ): Promise<InstanceType>
    {
        const instance = await this.resolveToken(token, resolveOptions, resolutionPath);
        return instance as InstanceType;
    }

    private async resolveToken(
        token: ServiceToken,
        resolveOptions: ResolveOptions,
        resolutionPath: ResolutionPath
    ): Promise<unknown>
    {
        if (typeof token === "string")
        {
            return this.resolveStringToken(token, resolveOptions, resolutionPath);
        }

        return this.resolveConstructorToken(token, resolveOptions, resolutionPath);
    }

    private async resolveStringToken(
        stringToken: string,
        resolveOptions: ResolveOptions,
        resolutionPath: ResolutionPath
    ): Promise<unknown>
    {
        const frameworkInstance = this.frameworkInstanceRegistry.findByTypeName(stringToken);

        if (frameworkInstance !== undefined)
        {
            return frameworkInstance;
        }

        const frameworkFactoryEntry = this.frameworkFactoryRegistrationBook.findByTypeName(stringToken);

        if (frameworkFactoryEntry !== undefined)
        {
            return this.instantiateViaFrameworkFactory(frameworkFactoryEntry, resolveOptions, resolutionPath);
        }

        const binding = this.bindingRegistry.findByToken(stringToken);

        if (binding === null)
        {
            throw new Error(
                `No binding registered for string token '${stringToken}'. ` +
                `Register it with container.bind('${stringToken}', YourImplementation) in a module's register() method.`
            );
        }

        return this.resolveFromBinding(binding, resolveOptions, resolutionPath);
    }

    private async resolveConstructorToken(
        constructorToken: ServiceConstructor,
        resolveOptions: ResolveOptions,
        resolutionPath: ResolutionPath
    ): Promise<unknown>
    {
        const frameworkInstance = this.frameworkInstanceRegistry.findByConstructor(constructorToken);

        if (frameworkInstance !== undefined)
        {
            return frameworkInstance;
        }

        const frameworkFactoryEntry = this.frameworkFactoryRegistrationBook.findByConstructor(constructorToken);

        if (frameworkFactoryEntry !== undefined)
        {
            return this.instantiateViaFrameworkFactory(frameworkFactoryEntry, resolveOptions, resolutionPath);
        }

        const binding = this.bindingRegistry.findByToken(constructorToken);

        if (binding !== null)
        {
            return this.resolveFromBinding(binding, resolveOptions, resolutionPath);
        }

        return this.instantiateConcreteClass(
            constructorToken,
            Lifetime.TRANSIENT,
            resolveOptions,
            resolutionPath
        );
    }

    /**
     * Dispatch a binding to the correct resolution path based on its kind.
     *
     * Class bindings walk the declared constructor parameters via the dependency map and
     * produce a new instance through reflection on the class itself. Factory bindings
     * delegate construction entirely to a user-supplied function; the container still
     * owns lifetime, caching, and the coalescing of concurrent first resolutions but
     * treats the instance content as opaque.
     */
    private async resolveFromBinding(
        binding: Binding,
        resolveOptions: ResolveOptions,
        resolutionPath: ResolutionPath
    ): Promise<unknown>
    {
        if (binding.kind === BindingKind.FACTORY)
        {
            return this.instantiateViaFactory(binding, resolveOptions, resolutionPath);
        }

        return this.instantiateConcreteClass(
            binding.implementation,
            binding.lifetime,
            resolveOptions,
            resolutionPath
        );
    }

    private async instantiateConcreteClass(
        concreteConstructor: ServiceConstructor,
        lifetime: Lifetime,
        resolveOptions: ResolveOptions,
        resolutionPath: ResolutionPath,
        // Optional pre-resolved class key. Callers that already know the exact class key
        // for `concreteConstructor` (e.g. `resolveByClassKey`, which enters this function
        // with the key already in hand) should pass it through here. Without this, the
        // function would fall back to `findClassKeyForConstructor`, which looks up the
        // constructor by `.name` — and throws "Ambiguous class name" when two scanned
        // classes happen to share a name, even though the caller already had the correct
        // key all along.
        preResolvedClassKey?: string
    ): Promise<unknown>
    {
        const classKey = preResolvedClassKey ?? this.findClassKeyForConstructor(concreteConstructor);

        // Production guard: when a compiled class registry is installed and we still
        // could not derive a class key, the constructor reference has no entry in
        // `byConstructor`. That can only happen when the class lacks a static export
        // path the bundler could follow — every userland class that participates in DI
        // is in the registry by construction. Falling through to a metadata-less
        // `new Ctor()` here would silently drop every declared dependency and produce
        // a half-built instance whose first method call crashes deep in user code.
        // Refuse loudly with a message that names the class and lists the export forms
        // that fix it.
        if (classKey === null && this.compiledClassRegistry !== null)
        {
            const className = readConstructorName(concreteConstructor);

            throw new Error(
                `Cannot resolve class '${className}' from the compiled class registry: ` +
                `no entry was found for this constructor reference. ` +
                `In production builds, every dependency-injected class must have a static export path the bundler can follow. ` +
                `Add an export form that the registry can import — for example 'export class ${className} { … }', ` +
                `'export { ${className} };', or 'export const alias = ${className};' — then re-run 'voltis build'.`
            );
        }

        const resolutionKey = classKey ?? `constructor:${concreteConstructor.name}`;

        // Descend into the key before any cache/in-flight checks so a cycle along this
        // path (A depends on B, B depends on A) is caught here, before it could wait on
        // its own in-flight construction below — a wait that would never end. Separate
        // resolutions of the same key, and sibling branches of one resolution, carry
        // paths of their own, so they never trip this check — a cached key coalesces
        // instead, and a cycle that spans them is refused when `resolveCoalesced`
        // checks the wait. A request-scoped key below a singleton is refused here too,
        // so a singleton cannot capture one from the request's store or by waiting.
        const constructionPath = resolutionPath.descendInto(resolutionKey, lifetime);

        this.refuseRequestScopedBuildWithoutStore(lifetime, resolutionKey, resolveOptions, constructionPath);

        const cachedInstance = this.findCachedInstance(lifetime, resolutionKey, resolveOptions);

        if (cachedInstance !== undefined)
        {
            return cachedInstance;
        }

        return await this.resolveCoalesced(
            lifetime,
            resolutionKey,
            resolveOptions,
            constructionPath,
            () => this.performInstantiation(
                concreteConstructor,
                classKey,
                lifetime,
                resolutionKey,
                resolveOptions,
                constructionPath
            )
        );
    }

    /**
     * Refuse to build a request-scoped registration for a resolution that
     * was given no store while a request scope is live. The request's own
     * instance is kept in that scope's store, which this resolution was
     * not handed, so the instance built here would be a second one that
     * only its caller holds. The store is never taken from the scope
     * instead: a resolve that starts a fresh path below a singleton's
     * factory would then put one request's instance into the singleton,
     * where the capture checks cannot see it.
     *
     * Outside a live scope there is no request whose instance the build
     * could differ from, so the registration is built for the call.
     *
     * Called after the descent, so a capture by a singleton is refused
     * first, with its own error.
     */
    private refuseRequestScopedBuildWithoutStore(
        lifetime: Lifetime,
        resolutionKey: string,
        resolveOptions: ResolveOptions,
        constructionPath: ResolutionPath
    ): void
    {
        if (lifetime !== Lifetime.REQUEST_SCOPED || resolveOptions.requestScopedInstanceStore !== undefined)
        {
            return;
        }

        if (RequestScope.hasActiveFrame() === false)
        {
            return;
        }

        throw new RequestScopedResolutionWithoutStoreError({
            requestScopedLabel: resolutionKey,
            dependencyPath: constructionPath.collectConstructionSteps(),
        });
    }

    /**
     * Coalesce concurrent first resolutions of one cached registration onto
     * a single construction. Without it, two resolutions could both miss the
     * cache and each construct an instance, and the second cache write would
     * silently replace the first: two callers holding different singletons,
     * or two instances of a request-scoped service with state written to the
     * one the rest of the request no longer sees. The construction is started
     * and recorded synchronously (no await in between), so every later
     * concurrent caller finds it.
     *
     * Coalescing is scoped exactly like caching — process-wide for
     * singletons, per request-scoped store for request-scoped registrations,
     * never across two requests. A transient registration, or a
     * request-scoped one resolved without a store outside any live request
     * scope, caches nowhere and constructs per call. A construction that
     * fails rejects every caller
     * waiting on it, and its entry is cleared, so the next resolution
     * retries.
     *
     * A caller about to wait on a construction another position started
     * checks the wait on its own path first, which refuses a wait that would
     * close a cycle across concurrent resolutions — a cyclic graph whose ends
     * are first resolved at the same moment fails loud instead of leaving
     * each waiting on the other.
     */
    private async resolveCoalesced(
        lifetime: Lifetime,
        resolutionKey: string,
        resolveOptions: ResolveOptions,
        constructionPath: ResolutionPath,
        construct: () => Promise<unknown>
    ): Promise<unknown>
    {
        const inFlightResolutions = this.findInFlightResolutionsFor(lifetime, resolveOptions);

        if (inFlightResolutions === null)
        {
            return await construct();
        }

        const existingResolution = inFlightResolutions.get(resolutionKey);

        if (existingResolution !== undefined)
        {
            constructionPath.beginWaitingOn(existingResolution);

            try
            {
                return await existingResolution.settlement;
            }
            finally
            {
                constructionPath.endWaitingOn();
            }
        }

        const startedResolution: InFlightResolution = {
            settlement: construct(),
            originatingPath: constructionPath,
        };

        inFlightResolutions.set(resolutionKey, startedResolution);

        try
        {
            return await startedResolution.settlement;
        }
        finally
        {
            inFlightResolutions.delete(resolutionKey);
        }
    }

    /**
     * The in-flight constructions a resolution of this lifetime coalesces
     * onto — the one process-wide map for singletons, the map kept for the
     * request's store for request-scoped registrations — or null when the
     * resolution caches nowhere and so has nothing to share.
     */
    private findInFlightResolutionsFor(
        lifetime: Lifetime,
        resolveOptions: ResolveOptions
    ): Map<string, InFlightResolution> | null
    {
        if (lifetime === Lifetime.SINGLETON)
        {
            return this.inFlightSingletonResolutions;
        }

        const requestScopedInstanceStore = resolveOptions.requestScopedInstanceStore;

        if (lifetime !== Lifetime.REQUEST_SCOPED || requestScopedInstanceStore === undefined)
        {
            return null;
        }

        const storeResolutions = this.inFlightRequestScopedResolutions.get(requestScopedInstanceStore);

        if (storeResolutions !== undefined)
        {
            return storeResolutions;
        }

        const createdStoreResolutions = new Map<string, InFlightResolution>();
        this.inFlightRequestScopedResolutions.set(requestScopedInstanceStore, createdStoreResolutions);

        return createdStoreResolutions;
    }

    private async performInstantiation(
        concreteConstructor: ServiceConstructor,
        classKey: string | null,
        lifetime: Lifetime,
        resolutionKey: string,
        resolveOptions: ResolveOptions,
        constructionPath: ResolutionPath
    ): Promise<unknown>
    {
        try
        {
            const classMetadata = classKey === null ? null : (this.dependencyMap.get(classKey) ?? null);
            const constructorArguments = classMetadata === null
                ? []
                : await this.resolveConstructorArguments(classMetadata, resolveOptions, constructionPath);

            // By the time we reach `performInstantiation`, upstream
            // resolution has already mapped any abstract token to its
            // concrete binding. `ServiceConstructor` is `abstract new`
            // because the public token type must accept abstract base
            // classes (Clock, Repository, etc.); the narrowed cast here
            // expresses that this specific call site receives the
            // concrete subset — i.e. something we can actually `new`.
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const concrete = concreteConstructor as new (...args: any[]) => unknown;
            const instance = new concrete(...constructorArguments);

            this.storeCachedInstance(lifetime, resolutionKey, instance, resolveOptions);

            return instance;
        }
        finally
        {
            // Settled in the same synchronous step that caches the instance,
            // so no caller can receive the instance while its key still
            // counts as under construction.
            constructionPath.markConstructionSettled();
        }
    }

    /**
     * Resolve a framework-owned factory entry with full lifetime and caching semantics.
     *
     * Builds a synthetic `FactoryBinding` from the registry entry so that the existing
     * `instantiateViaFactory` path — which already owns lifetime dispatch, caching, and
     * the coalescing of concurrent first resolutions — handles the execution. The resolution
     * key is derived from the `typeName` string (a string that is unique, minification-safe,
     * and stable across boots) rather than from a constructor reference whose name may be
     * mangled in a production bundle.
     */
    private async instantiateViaFrameworkFactory(
        entry: FrameworkFactoryEntry,
        resolveOptions: ResolveOptions,
        resolutionPath: ResolutionPath
    ): Promise<unknown>
    {
        const syntheticBinding: FactoryBinding = {
            kind: BindingKind.FACTORY,
            token: entry.typeName,
            factory: entry.factory,
            lifetime: entry.lifetime,
        };

        return this.instantiateViaFactory(syntheticBinding, resolveOptions, resolutionPath);
    }

    /**
     * Resolve a factory binding with full lifetime / caching / race-coalescing semantics.
     *
     * Structurally mirrors `instantiateConcreteClass` — cache lookup, coalescing of
     * concurrent first resolutions, cache store — but produces the instance by invoking
     * the user-supplied factory via `factoryRunner` rather than by constructing the class
     * directly.
     * The resolution key is derived from the binding token (not from any produced class),
     * so lifetime semantics are keyed to what the user registered, not to whatever the
     * factory happens to return.
     */
    private async instantiateViaFactory(
        factoryBinding: FactoryBinding,
        resolveOptions: ResolveOptions,
        resolutionPath: ResolutionPath
    ): Promise<unknown>
    {
        const resolutionKey = this.buildFactoryResolutionKey(factoryBinding);

        // Descend into the key before any cache/in-flight checks so a factory-to-factory
        // cycle (A's factory calls context.resolve(B); B's factory calls context.resolve(A))
        // is caught here rather than silently deadlocking through an in-flight map or
        // stack-overflowing through infinite transient recursion. The factory runs at
        // this construction's position, and `ServiceContainer.runFactory` resolves every
        // nested context.resolve call from it, so the path carries across factory
        // boundaries — one branch per call. That is also what lets the path refuse a
        // request-scoped key a singleton's factory asks for.
        const constructionPath = resolutionPath.descendInto(resolutionKey, factoryBinding.lifetime);

        this.refuseRequestScopedBuildWithoutStore(factoryBinding.lifetime, resolutionKey, resolveOptions, constructionPath);

        const cachedInstance = this.findCachedInstance(factoryBinding.lifetime, resolutionKey, resolveOptions);

        if (cachedInstance !== undefined)
        {
            return cachedInstance;
        }

        return await this.resolveCoalesced(
            factoryBinding.lifetime,
            resolutionKey,
            resolveOptions,
            constructionPath,
            () => this.performFactoryInstantiation(
                factoryBinding,
                resolutionKey,
                resolveOptions,
                constructionPath
            )
        );
    }

    private async performFactoryInstantiation(
        factoryBinding: FactoryBinding,
        resolutionKey: string,
        resolveOptions: ResolveOptions,
        constructionPath: ResolutionPath
    ): Promise<unknown>
    {
        try
        {
            const instance = await this.factoryRunner(
                factoryBinding.factory,
                resolveOptions.requestScopedInstanceStore,
                constructionPath
            );

            this.storeCachedInstance(factoryBinding.lifetime, resolutionKey, instance, resolveOptions);

            return instance;
        }
        finally
        {
            // Settled in the same synchronous step that caches the instance:
            // the factory's context outlives the factory, and a resolve issued
            // through it afterwards — a lazy resolver the instance carries —
            // must find this key no longer under construction.
            constructionPath.markConstructionSettled();
        }
    }

    private buildFactoryResolutionKey(factoryBinding: FactoryBinding): string
    {
        // Prefix the token in the resolution key so factory bindings cannot collide with
        // class-key-derived resolution keys (`modules/...#ClassName`) or the `constructor:`
        // fallback used for unbound concrete classes.
        if (typeof factoryBinding.token === "string")
        {
            return `factory:string:${factoryBinding.token}`;
        }

        // Under identifier-mangling minification, two distinct constructor-token
        // factory bindings can collapse onto the same `Function.prototype.name` —
        // and would silently share the same singleton cache slot, crossing the
        // streams between two unrelated services. Prefer the compiled class
        // registry's classKey (which is path-derived and globally unique) when
        // available so the cache key remains distinguishable in production.
        const registeredClassKey = this.compiledClassRegistry?.byConstructor.get(factoryBinding.token);

        if (registeredClassKey !== undefined)
        {
            return `factory:classKey:${registeredClassKey}`;
        }

        return `factory:constructor:${factoryBinding.token.name}`;
    }

    private async resolveConstructorArguments(
        classMetadata: ClassMetadata,
        resolveOptions: ResolveOptions,
        resolutionPath: ResolutionPath
    ): Promise<unknown[]>
    {
        const resolvedArguments: unknown[] = [];

        for (const parameterMetadata of classMetadata.constructorParameters)
        {
            resolvedArguments.push(
                await this.resolveParameter(
                    parameterMetadata,
                    classMetadata,
                    resolveOptions,
                    resolutionPath
                )
            );
        }

        return resolvedArguments;
    }

    /**
     * Public entry point for resolving a single parameter value during a method invocation
     * (e.g. controller action arguments). Starts a fresh resolution path internally since each
     * top-level invocation parameter is an independent resolution subtree — any genuine cycle
     * will be caught inside the parameter's own subtree via `resolveConstructorArguments`.
     *
     * This is the method callers outside the container (e.g. `InvocationParameterResolver`)
     * should use. The internal `resolveParameter` helper is kept private so external callers
     * cannot pass in a path belonging to an unrelated resolution.
     */
    public async resolveInvocationParameter(
        parameterMetadata: ParameterMetadata,
        owningClassMetadata: ClassMetadata,
        resolveOptions: ResolveOptions
    ): Promise<unknown>
    {
        const resolutionPath = ResolutionPath.startResolution();
        return this.resolveParameter(
            parameterMetadata,
            owningClassMetadata,
            resolveOptions,
            resolutionPath
        );
    }

    private async resolveParameter(
        parameterMetadata: ParameterMetadata,
        owningClassMetadata: ClassMetadata,
        resolveOptions: ResolveOptions,
        resolutionPath: ResolutionPath
    ): Promise<unknown>
    {
        if (parameterMetadata.isPrimitive)
        {
            // Optional primitives correctly resolve to undefined — that matches the
            // TypeScript declaration and is a valid runtime value.
            if (parameterMetadata.isOptional)
            {
                return undefined;
            }

            // Required primitives cannot be auto-injected. StructuralGraphValidator
            // catches this at boot for classes reachable from an explicit binding, but
            // the validator has no visibility into classes resolved only via a direct
            // `container.resolve(X)` call (and therefore never seeded into the walk).
            // Without this throw, the resolver would silently instantiate the class with
            // `undefined` where a real string/number/boolean was expected, corrupting the
            // instance at runtime with no error. Fail loudly here so the bug is visible
            // at the exact resolution site instead of being deferred into the instance's
            // own methods where the shape of `undefined` would cause confusing downstream
            // errors unrelated to the root cause.
            throw new Error(
                `Cannot resolve required primitive parameter '${parameterMetadata.name}: ${parameterMetadata.declaredTypeName}' of '${owningClassMetadata.className}'. ` +
                `The container cannot auto-inject primitive values (strings, numbers, booleans, etc.). ` +
                `Supply the value explicitly — for constructor parameters, register a factory binding ` +
                `(container.bindFactorySingleton(...)) that passes the primitive to the constructor; ` +
                `for method parameters (e.g. controller actions), read the value from the invoking framework ` +
                `surface instead (e.g. context.request.params). ` +
                `Alternatively, mark the parameter optional if its absence is valid at runtime.`
            );
        }

        if (parameterMetadata.declaredTypeName === null)
        {
            if (parameterMetadata.isOptional)
            {
                return undefined;
            }

            throw new Error(
                `Cannot resolve parameter '${parameterMetadata.name}' of '${owningClassMetadata.className}': no type annotation.`
            );
        }

        const frameworkInstance = this.frameworkInstanceRegistry.findByTypeName(parameterMetadata.declaredTypeName);

        if (frameworkInstance !== undefined)
        {
            return frameworkInstance;
        }

        const frameworkFactoryEntry = this.frameworkFactoryRegistrationBook.findByTypeName(parameterMetadata.declaredTypeName);

        if (frameworkFactoryEntry !== undefined)
        {
            return this.instantiateViaFrameworkFactory(frameworkFactoryEntry, resolveOptions, resolutionPath);
        }

        if (this.bindingRegistry.has(parameterMetadata.declaredTypeName))
        {
            return this.resolveStringToken(
                parameterMetadata.declaredTypeName,
                resolveOptions,
                resolutionPath
            );
        }

        if (parameterMetadata.dependencyKey !== null)
        {
            return this.resolveByClassKey(
                parameterMetadata.dependencyKey,
                resolveOptions,
                resolutionPath
            );
        }

        if (parameterMetadata.isOptional)
        {
            return undefined;
        }

        throw new Error(
            `Cannot resolve parameter '${parameterMetadata.name}: ${parameterMetadata.declaredTypeName}' of '${owningClassMetadata.className}'. ` +
            `No framework instance, binding or known class metadata matches this parameter. ` +
            `Consider explicitly binding '${parameterMetadata.declaredTypeName}' in a module's register() method.`
        );
    }

    private async resolveByClassKey(
        classKey: string,
        resolveOptions: ResolveOptions,
        resolutionPath: ResolutionPath
    ): Promise<unknown>
    {
        const classMetadata = this.dependencyMap.get(classKey);

        if (classMetadata === undefined)
        {
            throw new Error(
                `No class metadata found for canonical key '${classKey}'. ` +
                `This should never happen after structural validation — it indicates a compiler bug.`
            );
        }

        const concreteConstructor = await this.loadConstructorForClassKey(classKey, classMetadata);

        // Honour any explicit binding on the constructor token (e.g. container.singleton(MyService, MyService)
        // or container.bindFactorySingleton(MyService, factory)) so its configured lifetime
        // / factory is respected during auto-injection rather than silently downgraded to
        // a transient class instantiation.
        const constructorBinding = this.bindingRegistry.findByToken(concreteConstructor);

        if (constructorBinding !== null)
        {
            return this.resolveFromBinding(constructorBinding, resolveOptions, resolutionPath);
        }

        return this.instantiateConcreteClass(
            concreteConstructor,
            Lifetime.TRANSIENT,
            resolveOptions,
            resolutionPath,
            classKey
        );
    }

    /**
     * Framework-internal — resolves a constructor from its canonical
     * dependency-map key through the same hardened path auto-injection
     * uses (prod: compiled-registry identity lookup; dev: containment-
     * guarded dynamic import with per-key memoisation). The console
     * kernel dispatches manifest-discovered commands through this; it
     * is deliberately not exposed on the userland container API.
     */
    public async loadConstructorByClassKey(classKey: string): Promise<ServiceConstructor>
    {
        const classMetadata = this.dependencyMap.get(classKey);

        if (classMetadata === undefined)
        {
            throw new Error(
                `No class metadata found for canonical key '${classKey}'. ` +
                `The class may have moved or been renamed — re-run the compiler ` +
                `(or delete storage/framework/cache) so the maps regenerate.`
            );
        }

        return this.loadConstructorForClassKey(classKey, classMetadata);
    }

    private async loadConstructorForClassKey(
        classKey: string,
        classMetadata: ClassMetadata
    ): Promise<ServiceConstructor>
    {
        const cachedConstructor = this.loadedConstructorsByClassKey.get(classKey);

        if (cachedConstructor !== undefined)
        {
            return cachedConstructor;
        }

        // Bundled production builds install a compiled class registry that maps every
        // class key to its statically-imported constructor. When the registry is
        // present, it is the SINGLE source of truth: a bundled build has no source
        // files on disk and `Function.prototype.name` is mangled by minifiers, so any
        // dynamic-import / name-based fallback would either crash or silently bind
        // the wrong class. A miss here means the class lacks a static export path the
        // bundler could follow — fail loudly with an actionable message rather than
        // try to recover via mechanisms that are unsafe in production.
        if (this.compiledClassRegistry !== null)
        {
            const registeredConstructor = this.compiledClassRegistry.byClassKey.get(classKey);

            if (registeredConstructor === undefined)
            {
                throw new Error(
                    `Compiled class registry has no entry for class key '${classKey}' (class '${classMetadata.className}' in '${classMetadata.filePath}'). ` +
                    `In production builds, every dependency-injected class must have a static export path the bundler can follow. ` +
                    `Add an export form that the registry can import — for example 'export class ${classMetadata.className} { … }', ` +
                    `'export { ${classMetadata.className} };', or 'export const alias = ${classMetadata.className};' — then re-run 'voltis build'.`
                );
            }

            this.loadedConstructorsByClassKey.set(classKey, registeredConstructor);
            return registeredConstructor;
        }

        const absoluteModulePath = resolvePath(this.basePath, classMetadata.filePath);

        // Containment guard before dynamic import. `classMetadata.filePath` can reach us
        // from two sources: (a) fresh compilation, where SourceFileDiscoverer has already
        // enforced scope to the in-project `modules/` and `shared/` roots, or (b) the
        // on-disk cache at storage/framework/cache/dependency-map.json. The cache's
        // top-level-shape validation does not re-verify individual filePath values, so an
        // attacker (or accidental corruption) with write access to the cache file could
        // inject `../../etc/payload.ts` and have this line import() it from outside the
        // project root. Re-assert containment here using the same relative-path technique
        // `ImportSpecifierResolver.normaliseRelativePath` uses during compilation, so both
        // code paths converge on the same notion of "in-project".
        if (this.isOutsideBasePath(absoluteModulePath))
        {
            throw new Error(
                `Refusing to load class '${classMetadata.className}': its recorded file path '${classMetadata.filePath}' ` +
                `resolves to '${absoluteModulePath}', which is outside the application base path '${this.basePath}'. ` +
                `This usually indicates a corrupted or tampered dependency-map cache — delete ` +
                `'storage/framework/cache/dependency-map.json' and rebuild.`
            );
        }

        const importedModule: Record<string, unknown> = await import(absoluteModulePath);
        const exportedValue = this.readExportedConstructorFromImportedModule(importedModule, classMetadata);

        if (typeof exportedValue !== "function")
        {
            throw new Error(
                `Expected a class export of '${classMetadata.className}' in file '${classMetadata.filePath}' but found none. ` +
                `Ensure the class is exported from its source file via 'export class ${classMetadata.className}', ` +
                `'export { ${classMetadata.className} };', 'export default ${classMetadata.className};', ` +
                `or 'export const alias = ${classMetadata.className};'.`
            );
        }

        const concreteConstructor = exportedValue as ServiceConstructor;
        this.loadedConstructorsByClassKey.set(classKey, concreteConstructor);

        return concreteConstructor;
    }

    /**
     * Reads a class's exported value from a freshly-imported module record using
     * the precomputed export shape recorded by the dependency-map compiler:
     *
     * - `DEFAULT`: ESM exposes the default export under the `default` key.
     * - `NAMED`: the registry uses the binding name from `export { Foo }` /
     *   `export { Foo as Bar }` / `export const alias = Foo` — which is what
     *   {@link ClassMetadata.registryNamedExportIdentifier} captures.
     */
    private readExportedConstructorFromImportedModule(
        importedModule: Record<string, unknown>,
        classMetadata: ClassMetadata
    ): unknown
    {
        if (classMetadata.exportKind === ClassExportKind.DEFAULT)
        {
            return importedModule["default"];
        }

        return importedModule[classMetadata.registryNamedExportIdentifier];
    }

    private isOutsideBasePath(absolutePath: string): boolean
    {
        const relativeFromBase = relativePath(this.basePath, absolutePath);

        // `path.relative` returns "" when the two paths are equal, "foo/bar" for a
        // nested target, "../…" when the target escapes basePath, or an absolute path
        // when no relative route exists (e.g. different drive roots). Any of the
        // latter two shapes means the target lives outside basePath.
        if (relativeFromBase === "")
        {
            return false;
        }

        if (relativeFromBase.startsWith(".."))
        {
            return true;
        }

        return isAbsolutePath(relativeFromBase);
    }

    private findClassKeyForConstructor(concreteConstructor: ServiceConstructor): string | null
    {
        // When a compiled class registry is installed we are running a bundled build:
        // identity is the ONLY safe lookup, because `Function.prototype.name` may have
        // been mangled to a single character by a minifier and would silently match
        // the wrong class (or no class) via classNameIndex. A miss is meaningful here —
        // it means the constructor reference was never registered, which can only
        // happen when the class has no static export path. Fail loudly so the user
        // is told exactly what to fix, instead of silently constructing the class
        // with no DI metadata and crashing later.
        if (this.compiledClassRegistry !== null)
        {
            const identityClassKey = this.compiledClassRegistry.byConstructor.get(concreteConstructor);

            if (identityClassKey === undefined)
            {
                return null;
            }

            return identityClassKey;
        }

        const candidateClassKeys = this.classNameIndex.get(concreteConstructor.name);

        if (candidateClassKeys === undefined || candidateClassKeys.length === 0)
        {
            return null;
        }

        if (candidateClassKeys.length > 1)
        {
            throw new Error(
                `Ambiguous class name '${concreteConstructor.name}': multiple classes share this name in the scanned userland (${candidateClassKeys.join(", ")}). ` +
                `Use an explicit binding to resolve this ambiguity.`
            );
        }

        return candidateClassKeys[0] ?? null;
    }

    private findCachedInstance(
        lifetime: Lifetime,
        resolutionKey: string,
        resolveOptions: ResolveOptions
    ): unknown
    {
        if (lifetime === Lifetime.SINGLETON)
        {
            return this.singletonInstanceStore.get(resolutionKey);
        }

        if (lifetime === Lifetime.REQUEST_SCOPED)
        {
            return resolveOptions.requestScopedInstanceStore?.get(resolutionKey);
        }

        return undefined;
    }

    private storeCachedInstance(
        lifetime: Lifetime,
        resolutionKey: string,
        instance: unknown,
        resolveOptions: ResolveOptions
    ): void
    {
        if (lifetime === Lifetime.SINGLETON)
        {
            this.singletonInstanceStore.set(resolutionKey, instance);
            return;
        }

        if (lifetime === Lifetime.REQUEST_SCOPED)
        {
            resolveOptions.requestScopedInstanceStore?.set(resolutionKey, instance);
        }
    }
}
