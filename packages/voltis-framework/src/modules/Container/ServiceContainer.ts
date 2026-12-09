import { BindingRegistry } from "@voltis/modules/Container/BindingRegistry";
import { ContainerDisposedError } from "@voltis/modules/Container/ContainerDisposedError";
import { DependencyResolver } from "@voltis/modules/Container/DependencyResolver";
import { FrameworkFactoryRegistrationBook } from "@voltis/modules/Container/FrameworkFactoryRegistrationBook";
import { FrameworkInstanceRegistry } from "@voltis/modules/Container/FrameworkInstanceRegistry";
import { InvocationParameterResolver } from "@voltis/modules/Container/InvocationParameterResolver";
import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { SingletonInstanceStore } from "@voltis/modules/Container/Lifetime/SingletonInstanceStore";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { ResolutionPath } from "@voltis/modules/Container/ResolutionPath";
import { StructuralGraphValidator } from "@voltis/modules/Container/StructuralGraphValidator";
import { BindingKind } from "@voltis/modules/Container/Types/Binding";
import { ClassExportKind } from "@voltis/modules/Container/Types/ClassMetadata";
import type { ClassMetadata } from "@voltis/modules/Container/Types/ClassMetadata";
import type { ClassPlacement } from "@voltis/modules/Container/Types/ClassPlacement";
import type { CompiledClassRegistry } from "@voltis/modules/Container/Types/CompiledClassRegistry";
import type { DependencyMap } from "@voltis/modules/Container/Types/DependencyMap";
import type { GraphValidationOptions } from "@voltis/modules/Container/Types/GraphValidationOptions";
import { Lifetime } from "@voltis/modules/Container/Types/Lifetime";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { ServiceFactory } from "@voltis/modules/Container/Types/ServiceFactory";
import type { ServiceToken } from "@voltis/modules/Container/Types/ServiceToken";

export type ServiceContainerOptions = {
    readonly basePath: string;
    readonly dependencyMap: DependencyMap;
    readonly classNameIndex: ReadonlyMap<string, readonly string[]>;
    /**
     * Optional pre-compiled class registry produced by `voltis build`.
     *
     * When supplied, the resolver prefers static constructor lookups over dynamic
     * `import()` and identity-based class-key lookups over `Function.prototype.name`
     * — which is what makes a bundled, minified production build correct. When
     * absent (i.e. dev mode), the resolver falls back to its filesystem-backed
     * code paths and behaves exactly as it did before this option existed.
     */
    readonly compiledClassRegistry?: CompiledClassRegistry;
};

export class ServiceContainer
{
    private readonly basePath: string;
    private readonly dependencyMap: DependencyMap;
    private readonly classNameIndex: ReadonlyMap<string, readonly string[]>;
    private readonly compiledClassRegistry: CompiledClassRegistry | null;
    private readonly bindingRegistry: BindingRegistry;
    private readonly frameworkInstanceRegistry: FrameworkInstanceRegistry;
    private readonly frameworkFactoryRegistrationBook: FrameworkFactoryRegistrationBook;
    private readonly singletonInstanceStore: SingletonInstanceStore;
    private readonly dependencyResolver: DependencyResolver;
    private readonly invocationParameterResolver: InvocationParameterResolver;
    // Tracks whether a user-supplied factory is currently executing. Registering new
    // bindings while a factory is mid-resolution is disallowed — factories are for
    // construction, not configuration — so every bind*() method asserts this is zero
    // before registering. A counter (rather than a boolean) correctly handles nested
    // factory invocations that occur when a factory calls `context.resolve(...)` on a
    // dependency that is itself factory-bound.
    private factoryExecutionDepth: number;
    // Flipped by dispose() during graceful shutdown; resolution paths guard
    // on it so a torn-down container fails loud instead of silently
    // rebuilding released services.
    private disposed: boolean;

    public constructor(options: ServiceContainerOptions)
    {
        this.basePath = options.basePath;
        this.dependencyMap = options.dependencyMap;
        this.classNameIndex = options.classNameIndex;
        this.compiledClassRegistry = options.compiledClassRegistry ?? null;
        this.bindingRegistry = new BindingRegistry();
        this.frameworkInstanceRegistry = new FrameworkInstanceRegistry();
        this.frameworkFactoryRegistrationBook = new FrameworkFactoryRegistrationBook();
        this.singletonInstanceStore = new SingletonInstanceStore();
        this.factoryExecutionDepth = 0;
        this.disposed = false;
        this.dependencyResolver = new DependencyResolver({
            basePath: this.basePath,
            bindingRegistry: this.bindingRegistry,
            frameworkInstanceRegistry: this.frameworkInstanceRegistry,
            frameworkFactoryRegistrationBook: this.frameworkFactoryRegistrationBook,
            dependencyMap: this.dependencyMap,
            classNameIndex: this.classNameIndex,
            singletonInstanceStore: this.singletonInstanceStore,
            compiledClassRegistry: options.compiledClassRegistry,
            factoryRunner: (factory, requestScopedInstanceStore, factoryPath) => this.runFactory(
                factory,
                requestScopedInstanceStore,
                factoryPath
            ),
        });
        this.invocationParameterResolver = new InvocationParameterResolver({
            dependencyResolver: this.dependencyResolver,
        });
    }

    /**
     * The absolute path of the application's root folder, for a framework
     * module whose services read files kept under it, such as the
     * front-end build the View module reads.
     */
    public get applicationBasePath(): string
    {
        return this.basePath;
    }

    /**
     * Register a framework-owned singleton.
     *
     * `typeName`, when supplied, is the string under which userland parameter-type-based
     * injection will resolve this instance. Always supply this explicitly from
     * framework boot code (e.g. `Kernel.registerFrameworkSingletons`) so the
     * registration survives identifier-mangling minifiers in production bundles.
     * When omitted, defaults to `frameworkConstructor.name`.
     */
    public registerFrameworkSingleton<InstanceType extends object>(
        frameworkConstructor: ServiceConstructor<InstanceType>,
        instance: InstanceType,
        typeName?: string
    ): this
    {
        this.assertNotDisposed("register a framework singleton");
        const resolvedTypeName = typeName ?? frameworkConstructor.name;

        this.assertFrameworkTypeNameNotReservedByFactory(resolvedTypeName);
        this.assertFrameworkConstructorNotReservedByFactory(frameworkConstructor, resolvedTypeName);
        this.frameworkInstanceRegistry.register(frameworkConstructor, instance, resolvedTypeName);
        return this;
    }

    /**
     * Register a framework-owned singleton factory. The factory is invoked at most once
     * for the lifetime of the container; subsequent resolutions return the cached instance.
     *
     * Use for expensive shared framework resources (e.g. database connections, mail
     * transport clients) that require async construction or config-time configuration.
     *
     * `typeName` must be an explicit string literal matching the TypeScript class name
     * that userland type annotations use (e.g. `'DatabaseConnection'`). This is required
     * for minification-safe resolution in production bundles.
     *
     * Example:
     *
     *   container.registerFrameworkSingletonFactory(
     *       DatabaseConnection,
     *       async (context) => new DatabaseConnection(await context.resolve(ConfigRepository)),
     *       'DatabaseConnection'
     *   );
     */
    public registerFrameworkSingletonFactory<InstanceType>(
        frameworkConstructor: ServiceConstructor<InstanceType>,
        factory: ServiceFactory<InstanceType>,
        typeName: string
    ): this
    {
        this.assertNotDisposed("register a framework factory");
        return this.registerFrameworkFactoryBinding(frameworkConstructor, factory, Lifetime.SINGLETON, typeName);
    }

    /**
     * Register a framework-owned transient factory. The factory is invoked on every
     * resolution — no instance is cached. Use for cheap, stateless framework services
     * that need construction-time configuration.
     *
     * `typeName` must be an explicit string literal matching the TypeScript class name
     * used in userland type annotations.
     */
    public registerFrameworkTransientFactory<InstanceType>(
        frameworkConstructor: ServiceConstructor<InstanceType>,
        factory: ServiceFactory<InstanceType>,
        typeName: string
    ): this
    {
        this.assertNotDisposed("register a framework factory");
        return this.registerFrameworkFactoryBinding(frameworkConstructor, factory, Lifetime.TRANSIENT, typeName);
    }

    /**
     * Register a framework-owned request-scoped factory. The factory is invoked at most
     * once per HTTP request; every resolution within the same request returns the same
     * instance. Use for per-request framework resources (e.g. unit-of-work, request
     * loggers) that need construction-time configuration.
     *
     * `typeName` must be an explicit string literal matching the TypeScript class name
     * used in userland type annotations.
     */
    public registerFrameworkRequestScopedFactory<InstanceType>(
        frameworkConstructor: ServiceConstructor<InstanceType>,
        factory: ServiceFactory<InstanceType>,
        typeName: string
    ): this
    {
        this.assertNotDisposed("register a framework factory");
        return this.registerFrameworkFactoryBinding(frameworkConstructor, factory, Lifetime.REQUEST_SCOPED, typeName);
    }

    public bind<InstanceType>(
        token: ServiceToken<InstanceType>,
        implementation: ServiceConstructor<InstanceType>
    ): this
    {
        this.assertNotDisposed("register a binding");
        this.assertNotRegisteringDuringFactoryExecution();
        this.assertTokenDoesNotCollideWithFrameworkInstance(token);
        this.bindingRegistry.register({
            kind: BindingKind.CLASS,
            token: token,
            implementation: implementation as ServiceConstructor,
            lifetime: Lifetime.TRANSIENT,
        });
        return this;
    }

    public singleton<InstanceType>(
        token: ServiceToken<InstanceType>,
        implementation: ServiceConstructor<InstanceType>
    ): this
    {
        this.assertNotDisposed("register a binding");
        this.assertNotRegisteringDuringFactoryExecution();
        this.assertTokenDoesNotCollideWithFrameworkInstance(token);
        this.bindingRegistry.register({
            kind: BindingKind.CLASS,
            token: token,
            implementation: implementation as ServiceConstructor,
            lifetime: Lifetime.SINGLETON,
        });
        return this;
    }

    public transient<InstanceType>(
        token: ServiceToken<InstanceType>,
        implementation: ServiceConstructor<InstanceType>
    ): this
    {
        return this.bind(token, implementation);
    }

    public requestScoped<InstanceType>(
        token: ServiceToken<InstanceType>,
        implementation: ServiceConstructor<InstanceType>
    ): this
    {
        this.assertNotDisposed("register a binding");
        this.assertNotRegisteringDuringFactoryExecution();
        this.assertTokenDoesNotCollideWithFrameworkInstance(token);
        this.bindingRegistry.register({
            kind: BindingKind.CLASS,
            token: token,
            implementation: implementation as ServiceConstructor,
            lifetime: Lifetime.REQUEST_SCOPED,
        });
        return this;
    }

    /**
     * Register a transient factory binding. The factory is invoked once per `resolve()`
     * call and the returned instance is not cached. Use this for cheap or stateless
     * services whose construction requires user-supplied configuration.
     *
     * The factory may be sync or async. It must not register new bindings during its
     * execution — register all bindings in a module's `register()` method instead.
     *
     * Example:
     *
     *   container.bindFactory("PricingStrategy", (context) => {
     *       return new PricingStrategy({ marginPercent: 12 });
     *   });
     */
    public bindFactory<InstanceType>(
        token: ServiceToken<InstanceType>,
        factory: ServiceFactory<InstanceType>
    ): this
    {
        this.assertNotDisposed("register a factory binding");
        return this.registerFactoryBinding(token, factory, Lifetime.TRANSIENT);
    }

    /**
     * Register a singleton factory binding. The factory is invoked at most once for the
     * lifetime of the container; subsequent `resolve()` calls return the cached instance.
     * This is the right choice for expensive shared resources (database connections, HTTP
     * clients, caches) that need configuration-time construction.
     *
     * Example:
     *
     *   container.bindFactorySingleton("DatabaseConnection", async (context) => {
     *       const config = await context.resolve(ConfigService);
     *       return new DatabaseConnection(config.databaseUrl);
     *   });
     */
    public bindFactorySingleton<InstanceType>(
        token: ServiceToken<InstanceType>,
        factory: ServiceFactory<InstanceType>
    ): this
    {
        this.assertNotDisposed("register a factory binding");
        return this.registerFactoryBinding(token, factory, Lifetime.SINGLETON);
    }

    /**
     * Register a request-scoped factory binding. The factory is invoked at most once per
     * request-scoped instance store; every resolution within the same request returns the
     * same instance. Use for per-request state holders (unit-of-work, request-scoped
     * loggers, auth context objects) that require construction-time configuration.
     *
     * Example:
     *
     *   container.bindFactoryRequestScoped("RequestLogger", (context) => {
     *       return new RequestLogger({ level: "info", requestId: randomUUID() });
     *   });
     */
    public bindFactoryRequestScoped<InstanceType>(
        token: ServiceToken<InstanceType>,
        factory: ServiceFactory<InstanceType>
    ): this
    {
        this.assertNotDisposed("register a factory binding");
        return this.registerFactoryBinding(token, factory, Lifetime.REQUEST_SCOPED);
    }

    /**
     * Whether the container holds any explicit registration for the
     * token. Derived from {@link findRegisteredLifetime} — every
     * registration declares a lifetime, so "registered" and "has a
     * registered lifetime" are the same fact, and deriving one from the
     * other keeps the resolution-precedence walk in exactly one place: a
     * registry added to that walk is automatically visible here, and
     * drift between the two answers is unrepresentable.
     */
    public has(token: ServiceToken): boolean
    {
        return this.findRegisteredLifetime(token) !== null;
    }

    /**
     * Report how a token is registered with the container: the declared
     * {@link Lifetime} of its registration — `"singleton"` (one shared
     * instance for the whole process), `"transient"` (a fresh instance on
     * every resolve), or `"request-scoped"` (one instance per request or
     * console command or job attempt, memoised in the per-request store) — or `null`
     * when the container holds no registration for the token at all.
     *
     * This is registration introspection, not resolution: nothing is
     * constructed, and the answer comes purely from which registry owns
     * the token. This method owns the ONE resolution-precedence walk —
     * framework instance registry (pre-built instances, singleton by
     * definition; that registry stores no lifetime field), then the
     * framework factory book, then userland bindings — returning the
     * lifetime declared by the first registration that owns the token.
     * {@link has} derives from it.
     *
     * `RequestScopedServiceSlot.bind` is the canonical consumer: it fails
     * loud at boot unless a facade's backing service is genuinely
     * registered request-scoped, because the resolver only memoises
     * request-scoped registrations in the per-request store — any other
     * lifetime would silently hand out a fresh instance per call.
     *
     * Two edges to know:
     * - `null` means "no explicit registration", not "unresolvable": an
     *   unregistered concrete class still resolves through the
     *   dependency-map fallback (transiently), but it has no *declared*
     *   lifetime to report — inventing one here would mask exactly the
     *   mis-registration the slot guard exists to catch.
     * - The answer covers direct `resolve(token, …)` calls. Constructor
     *   auto-injection re-dispatches through any binding on the concrete
     *   class, which can honour a different lifetime than the token's own.
     */
    public findRegisteredLifetime(token: ServiceToken): Lifetime | null
    {
        if (typeof token === "string")
        {
            if (this.frameworkInstanceRegistry.hasTypeName(token))
            {
                return Lifetime.SINGLETON;
            }

            const factoryEntryForTypeName = this.frameworkFactoryRegistrationBook.findByTypeName(token);

            if (factoryEntryForTypeName !== undefined)
            {
                return factoryEntryForTypeName.lifetime;
            }

            return this.bindingRegistry.findByToken(token)?.lifetime ?? null;
        }

        if (this.frameworkInstanceRegistry.hasConstructor(token))
        {
            return Lifetime.SINGLETON;
        }

        const factoryEntryForConstructor = this.frameworkFactoryRegistrationBook.findByConstructor(token);

        if (factoryEntryForConstructor !== undefined)
        {
            return factoryEntryForConstructor.lifetime;
        }

        return this.bindingRegistry.findByToken(token)?.lifetime ?? null;
    }

    /**
     * The lifetime of the framework factory registered for `constructor`
     * (`registerFrameworkSingletonFactory()` and its siblings), or `null`
     * when none is. A userland binding of the same class is never read
     * here, unlike {@link findRegisteredLifetime}, so framework code can
     * check that its own registration exists, which no app can stand in
     * for.
     */
    public findFrameworkFactoryLifetime(constructor: ServiceConstructor): Lifetime | null
    {
        return this.frameworkFactoryRegistrationBook.findByConstructor(constructor)?.lifetime ?? null;
    }

    /**
     * Resolves `token` to an instance. A request-scoped registration is
     * built once for `requestScopedInstanceStore` and reused by every
     * later resolution through that store, which is how one request's
     * controller, middleware and exception handlers share an instance.
     *
     * The store is always passed in: this method never takes one from
     * the ambient request scope. Called with no store while a request
     * scope is live, it refuses to build a request-scoped registration,
     * as the token or as a dependency below it, with
     * `RequestScopedResolutionWithoutStoreError`: the instance would be
     * a second one, apart from the one the request shares. Code inside
     * a request that has no store to pass reaches a request-scoped
     * service through a request-scoped facade, which reads the scope's
     * store and passes it here.
     *
     * Called with no store outside any live scope, as at boot, it
     * builds a request-scoped registration for that call and keeps it
     * nowhere, so two such calls give two instances.
     */
    public async resolve<InstanceType>(
        token: ServiceToken<InstanceType>,
        requestScopedInstanceStore?: RequestScopedInstanceStore
    ): Promise<InstanceType>
    {
        this.assertNotDisposed("resolve a service");

        return this.dependencyResolver.resolve(token, {
            requestScopedInstanceStore: requestScopedInstanceStore,
        });
    }

    /**
     * Walks the dependencies below every class binding, and below each
     * of `options.additionalRootConstructors`, failing on a missing
     * binding, a circular dependency or a required primitive, and on a
     * singleton class binding that reaches a request-scoped service.
     */
    public validateGraph(options?: GraphValidationOptions): void
    {
        const structuralGraphValidator = new StructuralGraphValidator({
            dependencyMap: this.dependencyMap,
            classNameIndex: this.classNameIndex,
            bindingRegistry: this.bindingRegistry,
            frameworkInstanceRegistry: this.frameworkInstanceRegistry,
            frameworkFactoryRegistrationBook: this.frameworkFactoryRegistrationBook,
            additionalRootConstructors: options?.additionalRootConstructors ?? [],
            ...(this.compiledClassRegistry === null ? {} : { compiledClassRegistry: this.compiledClassRegistry }),
        });

        structuralGraphValidator.validate();
    }

    public getClassMetadata(classKey: string): ClassMetadata | null
    {
        return this.dependencyMap.get(classKey) ?? null;
    }

    public findClassMetadataByConstructor(concreteConstructor: ServiceConstructor): ClassMetadata | null
    {
        // When the compiled class registry is installed we are in a bundled build —
        // identity is the only minification-safe lookup. classNameIndex is a dev-only
        // fallback: under `bun run main.ts`, `Function.prototype.name` is preserved
        // and the dev-time index is reliable. Falling back to it in prod would let
        // a minified `.name` collision silently bind the wrong metadata, dropping
        // method-injected dependencies and corrupting controller actions.
        if (this.compiledClassRegistry !== null)
        {
            const identityClassKey = this.compiledClassRegistry.byConstructor.get(concreteConstructor);

            if (identityClassKey === undefined)
            {
                return null;
            }

            return this.dependencyMap.get(identityClassKey) ?? null;
        }

        const candidateKeys = this.classNameIndex.get(concreteConstructor.name);

        if (candidateKeys === undefined || candidateKeys.length !== 1)
        {
            return null;
        }

        const classKey = candidateKeys[0];

        if (classKey === undefined)
        {
            return null;
        }

        return this.dependencyMap.get(classKey) ?? null;
    }

    /**
     * Whether a class can be found again by its class key alone, in
     * development and in a production build alike. A build registers
     * only exported classes and looks them up by identity; development
     * finds them by name, so two scanned classes of one name are
     * `ambiguous` there, the same case `findClassMetadataByConstructor()`
     * answers with `null`.
     */
    public placementOf(concreteConstructor: ServiceConstructor): ClassPlacement
    {
        if (this.compiledClassRegistry !== null)
        {
            const identityClassKey = this.compiledClassRegistry.byConstructor.get(concreteConstructor);
            const identityMetadata = identityClassKey === undefined ? undefined : this.dependencyMap.get(identityClassKey);

            return identityMetadata === undefined
                ? { outcome: "unscanned" }
                : { outcome: "placed", metadata: identityMetadata };
        }

        const candidateClassKeys = this.classNameIndex.get(concreteConstructor.name) ?? [];

        if (candidateClassKeys.length > 1)
        {
            return { outcome: "ambiguous", candidateClassKeys: candidateClassKeys };
        }

        const [onlyClassKey] = candidateClassKeys;
        const metadata = onlyClassKey === undefined ? undefined : this.dependencyMap.get(onlyClassKey);

        if (metadata === undefined)
        {
            return { outcome: "unscanned" };
        }

        return metadata.exportKind === ClassExportKind.NONE
            ? { outcome: "unexported", metadata: metadata }
            : { outcome: "placed", metadata: metadata };
    }

    public createRequestScopedInstanceStore(): RequestScopedInstanceStore
    {
        this.assertNotDisposed("open a request scope");

        return new RequestScopedInstanceStore();
    }

    /**
     * Runs out-of-band work — a script, a boot-time warm-up — in a
     * request scope of its own: a fresh store, an
     * `OUT_OF_BAND` frame around `work`, and, once `work` settles, the
     * store disposed with its outcome, `completed`, or failed with
     * `threw` when `work` throws, whose error then propagates unchanged.
     * Disposal is what runs the work that ends a request scope: the unit
     * of work's request-end report, and the database's sweep of a
     * leaked manual transaction or stream. Inside it, repositories, the
     * unit of work and request-scoped services behave as they do in a
     * request. A disposed container refuses it with
     * `ContainerDisposedError`, before `work` runs.
     *
     * `work` receives the scope's store, because `resolve()` takes the
     * store explicitly and never takes one from the frame: resolving
     * through it gives a request-scoped dependency one instance for the
     * whole scope, and a `resolve()` inside `work` that reaches one with
     * no store is refused (`RequestScopedResolutionWithoutStoreError`).
     * Code that reads the frame — repositories, the unit of work,
     * request-scoped facades — needs nothing passed.
     *
     * The scope is always independent, even when called while a request
     * runs: `work` runs in a frame of its own with no parent, which
     * shadows the caller's, so it shares none of that request's scope
     * state — its unit of work, its database request state — and never
     * ends with it. A database transaction it is called inside is
     * another matter: that is async context, not scope state, so work
     * started inside `transactional()` runs in that transaction. Left
     * running once that transaction has begun to settle, it can no
     * longer stage, queue a callback or commit through it, nor have the
     * rows of a repository read tracked (`TransactionSettledError`).
     *
     * A queued job does not run through here: the job channel's kernel
     * opens a `JOB` frame of its own, carrying the job's context, and
     * disposes its store with the attempt's outcome.
     */
    public async runInScope<ResultType>(
        work: (requestScopedInstanceStore: RequestScopedInstanceStore) => Promise<ResultType> | ResultType
    ): Promise<ResultType>
    {
        const requestScopedInstanceStore = this.createRequestScopedInstanceStore();
        const frame: RequestScopeFrame = {
            requestScopedInstanceStore: requestScopedInstanceStore,
            channel: RequestScopeChannel.OUT_OF_BAND,
            channelContext: {},
            parentFrame: null,
        };

        try
        {
            const result = await RequestScope.run(frame, () => work(requestScopedInstanceStore));

            requestScopedInstanceStore.dispose({ outcome: "completed" });

            return result;
        }
        catch (workFailure)
        {
            requestScopedInstanceStore.dispose({ outcome: "failed", reason: "threw" });

            throw workFailure;
        }
    }

    /**
     * Release every held service instance — the container-dispose phase of
     * graceful shutdown. Clears the singleton cache and the framework
     * instance registry so held services (and everything they reference)
     * become collectable; registrations and the dependency map are recipes,
     * not resources, and are left in place. Subsequent resolutions and new
     * request scopes fail loud with {@link ContainerDisposedError}.
     * A resolution already in flight is allowed to settle for its caller,
     * but the disposed singleton store discards its write-back — the cache
     * can never be repopulated once released. Idempotent. Request-scoped
     * stores already open are unaffected — each kernel disposes its own
     * per-request store, and the drain has completed before this runs.
     */
    public dispose(): void
    {
        if (this.disposed === true)
        {
            return;
        }

        this.disposed = true;
        this.singletonInstanceStore.dispose();
        this.frameworkInstanceRegistry.clear();
    }

    public get isDisposed(): boolean
    {
        return this.disposed;
    }

    private assertNotDisposed(attemptedAction: string): void
    {
        if (this.disposed === true)
        {
            throw new ContainerDisposedError(attemptedAction);
        }
    }

    /**
     * Framework-internal — loads a constructor from its canonical
     * dependency-map key via the resolver's single hardened loading
     * path (compiled-registry identity in prod, containment-guarded
     * dynamic import in dev). Used by the console kernel to dispatch
     * manifest-discovered commands. Not exported from `voltis/container`.
     */
    public async loadConstructorByClassKey(classKey: string): Promise<ServiceConstructor>
    {
        this.assertNotDisposed("load a constructor by class key");

        return this.dependencyResolver.loadConstructorByClassKey(classKey);
    }

    public getInvocationParameterResolver(): InvocationParameterResolver
    {
        // Guarded like resolve(): this getter is how the kernels reach
        // parameter resolution for every controller action and console
        // command, so it must fail as loud as the direct paths once the
        // container has released its instances.
        this.assertNotDisposed("resolve invocation parameters");

        return this.invocationParameterResolver;
    }

    private registerFrameworkFactoryBinding<InstanceType>(
        frameworkConstructor: ServiceConstructor<InstanceType>,
        factory: ServiceFactory<InstanceType>,
        lifetime: Lifetime,
        typeName: string
    ): this
    {
        this.assertFrameworkTypeNameNotReservedBySingleton(typeName);
        this.assertFrameworkConstructorNotReservedBySingleton(frameworkConstructor, typeName);
        // Duplicate-constructor and duplicate-typeName checks are enforced inside register().
        this.frameworkFactoryRegistrationBook.register(
            frameworkConstructor as ServiceConstructor,
            typeName,
            factory as ServiceFactory,
            lifetime
        );
        return this;
    }

    private registerFactoryBinding<InstanceType>(
        token: ServiceToken<InstanceType>,
        factory: ServiceFactory<InstanceType>,
        lifetime: Lifetime
    ): this
    {
        this.assertNotRegisteringDuringFactoryExecution();
        this.assertTokenDoesNotCollideWithFrameworkInstance(token);
        this.bindingRegistry.register({
            kind: BindingKind.FACTORY,
            token: token,
            factory: factory as ServiceFactory,
            lifetime: lifetime,
        });
        return this;
    }

    private async runFactory(
        factory: ServiceFactory,
        requestScopedInstanceStore: RequestScopedInstanceStore | undefined,
        factoryPath: ResolutionPath
    ): Promise<unknown>
    {
        this.factoryExecutionDepth += 1;

        try
        {
            // `context.resolve(...)` resolves from the factory's own position on the
            // resolution path, so cycles spanning `context.resolve` calls are caught, and
            // calls the factory makes together each descend on a branch of their own. The
            // `context.container` escape hatch still routes through the public `resolve()`,
            // which starts a fresh path — that path is documented as the advanced escape
            // hatch, and users wanting cycle detection should prefer `context.resolve`.
            return await factory({
                resolve: (token) =>
                {
                    // Guarded like every other resolution entry point: a
                    // factory awaited across dispose() may finish the work
                    // it already has, but it must not pull NEW services out
                    // of a torn-down container — the recipes survive
                    // disposal, so an unguarded resolve here would quietly
                    // rebuild services the shutdown sequence just released.
                    this.assertNotDisposed("resolve a service");

                    return this.dependencyResolver.resolveWithinActiveResolution(
                        token,
                        { requestScopedInstanceStore: requestScopedInstanceStore },
                        factoryPath
                    );
                },
                container: this,
                requestScopedInstanceStore: requestScopedInstanceStore,
            });
        }
        finally
        {
            this.factoryExecutionDepth -= 1;
        }
    }

    private assertNotRegisteringDuringFactoryExecution(): void
    {
        if (this.factoryExecutionDepth === 0)
        {
            return;
        }

        // Registering a new binding while a factory is executing would let a single
        // request re-shape the container mid-resolution, producing behaviour that depends
        // on the order of resolves and the identity of the requesting thread. Factories
        // are strictly construction-time — treat any registration attempt as a bug and
        // fail loudly at the call site so the offending code is obvious in the stack
        // trace.
        throw new Error(
            `Cannot register a new binding while a factory is executing. ` +
            `Factories must only construct and return instances — move all bind(), singleton(), ` +
            `requestScoped(), bindFactory(), bindFactorySingleton(), and bindFactoryRequestScoped() ` +
            `calls to a module's register() method instead.`
        );
    }

    private assertTokenDoesNotCollideWithFrameworkInstance(token: ServiceToken): void
    {
        // Framework instances and factory services are resolved before userland bindings,
        // so a userland string token matching a framework-reserved name would be silently
        // shadowed at resolution time. Fail fast at bind time so the conflict is obvious.
        if (typeof token !== "string")
        {
            return;
        }

        if (this.frameworkInstanceRegistry.hasTypeName(token))
        {
            throw new Error(
                `Cannot bind string token '${token}' — it collides with a framework-registered singleton instance of the same name. ` +
                `Framework instances are resolved first and would silently shadow your binding at resolution time. ` +
                `Rename your interface token to something unambiguous, ` +
                `or resolve the framework class directly via its constructor reference.`
            );
        }

        if (this.frameworkFactoryRegistrationBook.hasTypeName(token))
        {
            throw new Error(
                `Cannot bind string token '${token}' — it collides with a framework-registered factory service of the same name. ` +
                `Framework factory services are resolved before userland bindings and would silently shadow your binding. ` +
                `Rename your interface token to something unambiguous, ` +
                `or resolve the framework class directly via its constructor reference.`
            );
        }
    }

    private assertFrameworkTypeNameNotReservedByFactory(typeName: string): void
    {
        if (this.frameworkFactoryRegistrationBook.hasTypeName(typeName))
        {
            throw new Error(
                `Cannot register framework singleton for type name '${typeName}' — ` +
                `a framework factory service is already registered under that name. ` +
                `Each framework type name may only be registered once, either as a singleton or as a factory.`
            );
        }
    }

    private assertFrameworkTypeNameNotReservedBySingleton(typeName: string): void
    {
        if (this.frameworkInstanceRegistry.hasTypeName(typeName))
        {
            throw new Error(
                `Cannot register framework factory for type name '${typeName}' — ` +
                `a framework singleton instance is already registered under that name. ` +
                `Each framework type name may only be registered once, either as a singleton or as a factory.`
            );
        }
    }

    private assertFrameworkConstructorNotReservedBySingleton(
        frameworkConstructor: ServiceConstructor,
        typeName: string
    ): void
    {
        if (this.frameworkInstanceRegistry.hasConstructor(frameworkConstructor))
        {
            throw new Error(
                `Cannot register framework factory for type name '${typeName}' — ` +
                `this constructor is already registered as a framework singleton instance. ` +
                `Each framework constructor may only be registered once.`
            );
        }
    }

    private assertFrameworkConstructorNotReservedByFactory(
        frameworkConstructor: ServiceConstructor,
        typeName: string
    ): void
    {
        if (!this.frameworkFactoryRegistrationBook.hasConstructor(frameworkConstructor))
        {
            return;
        }

        const existingTypeName = this.frameworkFactoryRegistrationBook.findTypeNameByConstructor(frameworkConstructor) ?? "(unknown)";

        throw new Error(
            `Cannot register framework singleton for type name '${typeName}' — ` +
            `this constructor is already registered as a framework factory service under type name '${existingTypeName}'. ` +
            `Each framework constructor may only be registered once.`
        );
    }
}
