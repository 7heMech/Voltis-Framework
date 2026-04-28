import { BindingRegistry } from "@voltis/modules/Container/BindingRegistry";
import type { CircularDependencyDetector } from "@voltis/modules/Container/CircularDependencyDetector";
import { DependencyResolver } from "@voltis/modules/Container/DependencyResolver";
import { FrameworkInstanceRegistry } from "@voltis/modules/Container/FrameworkInstanceRegistry";
import { InvocationParameterResolver } from "@voltis/modules/Container/InvocationParameterResolver";
import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { SingletonInstanceStore } from "@voltis/modules/Container/Lifetime/SingletonInstanceStore";
import { StructuralGraphValidator } from "@voltis/modules/Container/StructuralGraphValidator";
import { BindingKind } from "@voltis/modules/Container/Types/Binding";
import type { ClassMetadata } from "@voltis/modules/Container/Types/ClassMetadata";
import type { CompiledClassRegistry } from "@voltis/modules/Container/Types/CompiledClassRegistry";
import type { DependencyMap } from "@voltis/modules/Container/Types/DependencyMap";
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

    public constructor(options: ServiceContainerOptions)
    {
        this.basePath = options.basePath;
        this.dependencyMap = options.dependencyMap;
        this.classNameIndex = options.classNameIndex;
        this.compiledClassRegistry = options.compiledClassRegistry ?? null;
        this.bindingRegistry = new BindingRegistry();
        this.frameworkInstanceRegistry = new FrameworkInstanceRegistry();
        this.singletonInstanceStore = new SingletonInstanceStore();
        this.factoryExecutionDepth = 0;
        this.dependencyResolver = new DependencyResolver({
            basePath: this.basePath,
            bindingRegistry: this.bindingRegistry,
            frameworkInstanceRegistry: this.frameworkInstanceRegistry,
            dependencyMap: this.dependencyMap,
            classNameIndex: this.classNameIndex,
            singletonInstanceStore: this.singletonInstanceStore,
            compiledClassRegistry: options.compiledClassRegistry,
            factoryRunner: (factory, requestScopedInstanceStore, circularDependencyDetector) => this.runFactory(
                factory,
                requestScopedInstanceStore,
                circularDependencyDetector
            ),
        });
        this.invocationParameterResolver = new InvocationParameterResolver({
            dependencyResolver: this.dependencyResolver,
        });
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
        this.frameworkInstanceRegistry.register(frameworkConstructor, instance, typeName);
        return this;
    }

    public bind<InstanceType>(
        token: ServiceToken<InstanceType>,
        implementation: ServiceConstructor<InstanceType>
    ): this
    {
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
        return this.registerFactoryBinding(token, factory, Lifetime.REQUEST_SCOPED);
    }

    public has(token: ServiceToken): boolean
    {
        if (typeof token === "string")
        {
            if (this.frameworkInstanceRegistry.hasTypeName(token))
            {
                return true;
            }

            return this.bindingRegistry.has(token);
        }

        if (this.frameworkInstanceRegistry.hasConstructor(token))
        {
            return true;
        }

        return this.bindingRegistry.has(token);
    }

    public async resolve<InstanceType>(
        token: ServiceToken<InstanceType>,
        requestScopedInstanceStore?: RequestScopedInstanceStore
    ): Promise<InstanceType>
    {
        return this.dependencyResolver.resolve(token, {
            requestScopedInstanceStore: requestScopedInstanceStore,
        });
    }

    public validateGraph(): void
    {
        const structuralGraphValidator = new StructuralGraphValidator({
            dependencyMap: this.dependencyMap,
            classNameIndex: this.classNameIndex,
            bindingRegistry: this.bindingRegistry,
            frameworkInstanceRegistry: this.frameworkInstanceRegistry,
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

    public createRequestScopedInstanceStore(): RequestScopedInstanceStore
    {
        return new RequestScopedInstanceStore();
    }

    public getInvocationParameterResolver(): InvocationParameterResolver
    {
        return this.invocationParameterResolver;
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
        circularDependencyDetector: CircularDependencyDetector
    ): Promise<unknown>
    {
        this.factoryExecutionDepth += 1;

        try
        {
            // `context.resolve(...)` threads the outer resolution's detector through the
            // factory boundary so cycles spanning `context.resolve` calls are caught. The
            // `context.container` escape hatch still routes through the public `resolve()`,
            // which starts a fresh detector — that path is documented as the advanced
            // escape hatch, and users wanting cycle detection should prefer `context.resolve`.
            return await factory({
                resolve: (token) => this.dependencyResolver.resolveWithinActiveResolution(
                    token,
                    { requestScopedInstanceStore: requestScopedInstanceStore },
                    circularDependencyDetector
                ),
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
        // Framework instances are resolved by type name before userland bindings in
        // `resolveStringToken`, so a userland string token matching a framework instance
        // name (e.g. binding 'Router', 'MiddlewareGlobalRegistry') would be silently
        // shadowed at resolution time. Fail fast at bind time instead so the conflict
        // is obvious at the exact `container.bind(...)` call that caused it.
        //
        // Constructor-token collisions (a userland class whose .name matches a framework
        // instance type name) are a separate, more nuanced case tracked by the
        // "Constructor Name Collision in DependencyResolver ClassKey Lookup" ticket
        // and are not covered by this guard.
        // VOLT-112
        if (typeof token !== "string")
        {
            return;
        }

        if (!this.frameworkInstanceRegistry.hasTypeName(token))
        {
            return;
        }

        throw new Error(
            `Cannot bind string token '${token}' — it collides with a framework-registered instance of the same name ` +
            `(e.g. 'Router', 'MiddlewareGlobalRegistry'). Framework instances are resolved first and would silently ` +
            `shadow your binding at resolution time. Rename your interface token to something unambiguous, ` +
            `or resolve the framework class directly via its constructor reference.`
        );
    }
}
