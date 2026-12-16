import { ConfigRepository } from "#voltis/modules/Config/ConfigRepository";
import { DependencyMapCompiler } from "#voltis/modules/Container/MapCompilation/DependencyMapCompiler";
import type { CompiledDependencyMapArtefacts } from "#voltis/modules/Container/MapCompilation/DependencyMapCompiler";
import { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { EventDispatcher } from "#voltis/modules/Events/EventDispatcher";
import { ListenerRegistrationWindow } from "#voltis/modules/Events/ListenerRegistrationWindow";
import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";
import { CorsRequestProcessor } from "#voltis/modules/Http/Cors/CorsRequestProcessor";
import { ForwardedHeaderResolver } from "#voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { CookieManager } from "#voltis/modules/Http/Cookies/CookieManager";
import { SecurityHeaderStamper } from "#voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";
import { BracketKeyExpander } from "#voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";
import { JsonBodyShapeGuard } from "#voltis/modules/Http/Inputs/JsonBodyShapeGuard";
import { UrlGenerator } from "#voltis/modules/Http/Url/UrlGenerator";
import type { ExceptionHandlerMapping } from "#voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { Router } from "#voltis/modules/Http/main";
import { InputTransformGlobalRegistry } from "#voltis/modules/Http/Inputs/Transforms/InputTransformGlobalRegistry";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { MiddlewareGroupRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGroupRegistry";
import { MiddlewareAliasRegistry } from "#voltis/modules/Http/Middleware/MiddlewareAliasRegistry";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { QueueManager } from "#voltis/modules/Queue/QueueManager";
import { ScheduleRegistrationWindow } from "#voltis/modules/Queue/Scheduling/ScheduleRegistrationWindow";
import { ServerManager } from "#voltis/modules/Server/ServerManager";
import { AuthLifecycle } from "#voltis/modules/Auth/AuthLifecycle";
import { AuthManager } from "#voltis/modules/Auth/AuthManager";
import { SessionLifecycle } from "#voltis/modules/Session/SessionLifecycle";
import type { HttpServerStopOptions } from "#voltis/modules/Server/HttpServer";
import type { ServerInstanceRecorder } from "#voltis/modules/Server/Instance/ServerInstanceRecorder";
import { Application } from "#voltis/modules/System/Application";
import type { ModuleShutdownFailure } from "#voltis/modules/System/Shutdown/ShutdownReport";
import type { ShutdownBudget } from "#voltis/modules/System/Shutdown/ShutdownBudget";
import type { CompiledArtefacts } from "#voltis/modules/System/CompiledArtefacts";
import { getCompiledArtefacts } from "#voltis/modules/System/CompiledArtefacts";
import { CompiledDependencyMapHydrator } from "#voltis/modules/System/CompiledDependencyMapHydrator";
import { FrameworkModule } from "#voltis/modules/System/FrameworkModule";
import { ModuleDiscoverer } from "#voltis/modules/System/ModuleRegistry/ModuleDiscoverer";
import { ModuleLoader } from "#voltis/modules/System/ModuleRegistry/ModuleLoader";
import { ModuleRegistrar } from "#voltis/modules/System/ModuleRegistry/ModuleRegistrar";
import { ViewRenderer } from "#voltis/modules/View/Rendering/ViewRenderer";
import { FormMethodOverride } from "#voltis/modules/Http/FormMethodOverride";
import { RequestIdPolicy } from "#voltis/modules/Http/RequestId/RequestIdPolicy";
import { PublicFileIndex } from "#voltis/modules/Http/PublicFiles/PublicFileIndex";
import type { ErrorViewMap } from "#voltis/modules/Http/ExceptionHandling/ErrorViewMap";

export type SystemKernelOptions = {
    readonly basePath: string;
    readonly application: Application;
    readonly configRepository: ConfigRepository;
    readonly router: Router;
    readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    /**
     * The application-wide input-transform registry, collected from the HTTP
     * kernel definition's `inputTransforms` field. Threaded down to the server
     * alongside {@link middlewareGlobalRegistry}. Optional — omitted by a
     * headless boot that declares no transforms; defaults to an empty registry.
     */
    readonly inputTransformGlobalRegistry?: InputTransformGlobalRegistry;
    readonly corsRequestProcessor: CorsRequestProcessor | null;
    readonly hostname: string;
    readonly port: number;
    /**
     * Framework modules that register injectable services on the container.
     *
     * Each entry is a {@link FrameworkModule} subclass that calls
     * `container.registerFramework*Factory` for the services it owns. The kernel
     * calls `register()` on each module in order, after framework singletons have
     * been registered and before userland module registration begins.
     *
     * Pass an empty array (the default) when no framework modules need to register
     * additional services for a given application.
     */
    readonly frameworkModules?: readonly FrameworkModule[];
    /**
     * Userland global exception handler mappings, registered via
     * `app.exceptionHandlers(...)` in `bootstrap/App.ts`. Threaded down into
     * the `HttpKernel` so the global resolver layer has them available when
     * an exception escapes a controller action.
     */
    readonly exceptionHandlers?: readonly ExceptionHandlerMapping[];
    /**
     * The views the application mapped to error statuses, declared as
     * `errorViews` on its HTTP kernel. Threaded down into the HTTP
     * kernel's default exception handler, as the mappings above are.
     */
    readonly errorViews?: ErrorViewMap;
    /**
     * The single-instance guard + status recorder, built by the
     * Application (which holds the config, logger paths, and shutdown
     * timings the record needs) and threaded down to the ServerManager.
     * Optional — kernel constructions in tests omit it, and the run
     * path then performs no instance recording.
     */
    readonly instanceRecorder?: ServerInstanceRecorder;
};

export class SystemKernel
{
    private readonly basePath: string;
    private readonly application: Application;
    private readonly configRepository: ConfigRepository;
    private readonly router: Router;
    private readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    private readonly inputTransformGlobalRegistry: InputTransformGlobalRegistry;
    private readonly middlewareGroupRegistry: MiddlewareGroupRegistry;
    private readonly middlewareAliasRegistry: MiddlewareAliasRegistry;
    private readonly corsRequestProcessor: CorsRequestProcessor | null;
    private readonly hostname: string;
    private readonly port: number;
    private readonly frameworkModules: readonly FrameworkModule[];
    private readonly exceptionHandlers: readonly ExceptionHandlerMapping[];
    private readonly errorViews: ErrorViewMap | undefined;
    private readonly instanceRecorder: ServerInstanceRecorder | null;
    private serverManager!: ServerManager;
    private serviceContainer!: ServiceContainer;
    // Retained past boot so the shutdown passes can iterate the loaded
    // userland modules in reverse registration order.
    private moduleRegistrar: ModuleRegistrar | null = null;

    public constructor(options: SystemKernelOptions)
    {
        this.basePath = options.basePath;
        this.application = options.application;
        this.configRepository = options.configRepository;
        this.router = options.router;
        this.middlewareGlobalRegistry = options.middlewareGlobalRegistry;
        this.inputTransformGlobalRegistry = options.inputTransformGlobalRegistry ?? new InputTransformGlobalRegistry();
        this.middlewareGroupRegistry = new MiddlewareGroupRegistry();
        this.middlewareAliasRegistry = new MiddlewareAliasRegistry();
        this.corsRequestProcessor = options.corsRequestProcessor;
        this.hostname = options.hostname;
        this.port = options.port;
        this.frameworkModules = options.frameworkModules ?? [];
        this.exceptionHandlers = options.exceptionHandlers ?? [];
        this.errorViews = options.errorViews;
        this.instanceRecorder = options.instanceRecorder ?? null;
    }

    public async boot(): Promise<void>
    {
        const kernelLog = log().channel("Kernel");

        kernelLog.info("System kernel booting...");

        const installedCompiledArtefacts = getCompiledArtefacts();

        if (installedCompiledArtefacts !== null)
        {
            kernelLog.debug("Loading pre-compiled dependency map from bundled artefacts...");
        }
        else
        {
            kernelLog.debug("Compiling dependency map...");
        }

        const compiledDependencyMapArtefacts = await this.resolveDependencyMapArtefacts(installedCompiledArtefacts);
        kernelLog.info(`Dependency map ready with ${compiledDependencyMapArtefacts.dependencyMap.size} classes.`);

        this.serviceContainer = this.createServiceContainer(compiledDependencyMapArtefacts, installedCompiledArtefacts);
        this.registerFrameworkSingletons(this.serviceContainer);

        kernelLog.debug("Registering framework module services...");
        this.registerFrameworkModules(this.serviceContainer);
        kernelLog.info(`Framework module services registered (${this.frameworkModules.length} module(s)).`);

        // Every framework module that dispatches events of its own took
        // its dispatcher while it registered. Closed here, before any
        // application code loads, so nothing else can dispatch one.
        if (this.serviceContainer.has(EventDispatcher))
        {
            (await this.serviceContainer.resolve(EventDispatcher)).closeFrameworkEvents();
        }

        kernelLog.debug("Discovering userland modules...");
        const moduleRegistrar = await this.loadUserlandModules(installedCompiledArtefacts);
        this.moduleRegistrar = moduleRegistrar;
        kernelLog.info(`Discovered ${moduleRegistrar.moduleCount()} userland modules.`);

        kernelLog.debug("Collecting module config contributions...");
        moduleRegistrar.collectConfigContributions(this.configRepository);

        kernelLog.debug("Booting framework modules (post-config validation pass)...");
        await this.bootFrameworkModules(this.serviceContainer);

        kernelLog.debug("Registering module bindings...");
        moduleRegistrar.registerAll(this.serviceContainer);

        kernelLog.debug("Registering module event listeners...");
        const listenerClasses = await this.registerEventListeners(moduleRegistrar);

        kernelLog.debug("Registering module schedules...");
        const scheduledJobClasses = await this.registerSchedules(moduleRegistrar);

        kernelLog.debug("Validating dependency graph...");
        // TODO (post-MVP): seed every scanned class extending Job as a root,
        // as the scheduled ones are. A job queued only through queue() is not
        // walked, so a wiring error below it fails its first attempt rather
        // than the boot.
        this.serviceContainer.validateGraph({
            additionalRootConstructors: [...listenerClasses, ...scheduledJobClasses],
        });
        kernelLog.debug("Dependency graph validation succeeded.");

        kernelLog.debug("Registering module middleware groups and aliases...");
        moduleRegistrar.registerMiddlewareGroups(
            this.middlewareGroupRegistry,
            this.middlewareAliasRegistry
        );

        kernelLog.debug("Booting modules...");
        await moduleRegistrar.bootAll(this.serviceContainer);

        // Auth.configure() belongs in a module's boot(): with every module
        // booted, a later call is refused, so the users table is fixed
        // before the first request or command. A kernel without the Auth
        // module has nothing to close.
        const authManagerConstructor = AuthManager as unknown as ServiceConstructor<AuthManager>;

        if (this.serviceContainer.has(authManagerConstructor))
        {
            (await this.serviceContainer.resolve(authManagerConstructor)).closeConfiguration();
        }

        kernelLog.debug("Compiling routes...");
        this.router.compile(this.serviceContainer, this.middlewareGroupRegistry, this.middlewareAliasRegistry);
        kernelLog.info(`Routing initialised with ${this.router.count()} compiled routes.`);

        // Resolve the trusted-proxy resolver once here — registered by
        // HttpFrameworkModule, which ran in the earlier register/boot
        // passes — and thread it into the server like router/cors, so the
        // per-request hot path never touches the container. A minimal kernel
        // with no HttpFrameworkModule (e.g. a headless boot in tests) has
        // none registered; fall back to the safe direct-connection resolver
        // (trust no proxies) rather than auto-wiring an unconfigured instance
        // from the dependency map.
        const resolverConstructor = ForwardedHeaderResolver as unknown as ServiceConstructor<ForwardedHeaderResolver>;
        const trustedProxyResolver = this.serviceContainer.has(resolverConstructor)
            ? await this.serviceContainer.resolve(resolverConstructor)
            : ForwardedHeaderResolver.disabled();

        // Resolve the cookie manager the same way — registered by
        // HttpFrameworkModule, threaded into the server like the proxy resolver
        // so the per-request hot path (inbound decrypt + outbound flush) never
        // touches the container. A minimal kernel with no HttpFrameworkModule
        // (headless boot) falls back to the no-crypto plaintext manager.
        const cookieManagerConstructor = CookieManager as unknown as ServiceConstructor<CookieManager>;
        const cookieManager = this.serviceContainer.has(cookieManagerConstructor)
            ? await this.serviceContainer.resolve(cookieManagerConstructor)
            : CookieManager.plaintext();

        // Resolve the security-header stamper the same way — registered by
        // HttpFrameworkModule from the (optional) `http.securityHeaders`
        // block. A minimal kernel with no HttpFrameworkModule falls back to
        // the default policy, so responses carry the secure defaults on
        // headless boots too.
        const securityHeaderStamperConstructor =
            SecurityHeaderStamper as unknown as ServiceConstructor<SecurityHeaderStamper>;
        const securityHeaderStamper = this.serviceContainer.has(securityHeaderStamperConstructor)
            ? await this.serviceContainer.resolve(securityHeaderStamperConstructor)
            : SecurityHeaderStamper.withDefaultPolicy();

        // Resolve the URL generator once and thread it into the server so each
        // per-request Context can build its Redirector (`context.redirect`)
        // synchronously. Registered (lazily) by HttpFrameworkModule and depends
        // on the now-compiled router; a minimal kernel with no HttpFrameworkModule
        // has none, leaving `context.redirect` unavailable (it throws if used).
        const urlGenerator = this.serviceContainer.has(UrlGenerator)
            ? await this.serviceContainer.resolve(UrlGenerator)
            : undefined;

        // The global request-body cap, threaded into the server like
        // hostname/port. Read from the kernel's own repository (never the
        // global accessor — headless boots may not have it bootstrapped).
        // HttpFrameworkModule already failed the boot on a missing or
        // malformed value, so absence here only means a minimal kernel
        // with no `config/http.ts` at all: no framework cap.
        const globalMaxBodySize = this.configRepository.has("http.maxBodySize")
            ? this.configRepository.getOrFail<number>("http.maxBodySize")
            : null;

        // The optional SSE heartbeat interval. HttpFrameworkModule already failed 
        // the boot on a malformed value; absence (no `http.streaming` block, or a headless kernel)
        // leaves it undefined and the response helpers apply the framework default.
        const streamingConfig = this.configRepository.has("http.streaming.heartbeatIntervalMs")
            ? { heartbeatIntervalMs: this.configRepository.getOrFail<number>("http.streaming.heartbeatIntervalMs") }
            : undefined;

        // Resolve the configured bracket-key expander (registered by HttpFrameworkModule from the
        // http.bracketExpansion limits) and thread it into the server for request construction. A
        // minimal kernel with no HttpFrameworkModule — the same headless path the cookie manager and
        // URL generator above handle — wires an engine-default expander so request construction still
        // gets its required dependency. This is composition-root wiring, not the request defaulting
        // its own dependency: every HttpRequest still receives an expander explicitly.
        const inputExpander = this.serviceContainer.has(BracketKeyExpander)
            ? await this.serviceContainer.resolve(BracketKeyExpander)
            : new BracketKeyExpander();

        // The JSON body guard, registered by HttpFrameworkModule from the
        // http.jsonBody limits. A minimal kernel with no HttpFrameworkModule
        // leaves it out, and the server holds bodies to the default limits.
        const jsonBodyShapeGuard = this.serviceContainer.has(JsonBodyShapeGuard)
            ? await this.serviceContainer.resolve(JsonBodyShapeGuard)
            : undefined;

        // The session system, registered by SessionFrameworkModule and
        // threaded into the server like the cookie manager: the kernel
        // finalises each request's session through it, and each request's
        // Context reads `context.session` through it. A kernel without the
        // Session module has none, and serves requests without sessions.
        const sessionLifecycleConstructor = SessionLifecycle as unknown as ServiceConstructor<SessionLifecycle>;
        const sessionBinding = this.serviceContainer.has(sessionLifecycleConstructor)
            ? await this.serviceContainer.resolve(sessionLifecycleConstructor)
            : undefined;

        // The auth system, registered by AuthFrameworkModule and threaded
        // into the server as the session system is: each request's Context
        // reads `context.auth` and `context.user` through it, and the
        // server asks it to check the routes as it starts. A kernel
        // without the Auth module has none.
        const authLifecycleConstructor = AuthLifecycle as unknown as ServiceConstructor<AuthLifecycle>;
        const authBinding = this.serviceContainer.has(authLifecycleConstructor)
            ? await this.serviceContainer.resolve(authLifecycleConstructor)
            : undefined;

        // The view renderer, registered by ViewFrameworkModule and threaded
        // into the server so each request's response can render a view
        // without touching the container. A kernel without the View module
        // has none, and `response.view()` then throws if used.
        const viewRenderer = this.serviceContainer.has(ViewRenderer)
            ? await this.serviceContainer.resolve(ViewRenderer)
            : undefined;

        // Whether a form may name the method its request is handled as
        // (`http.allowMethodSpoofing`). HttpFrameworkModule already failed
        // the boot on a value that is not a boolean; a kernel with no
        // `config/http.ts` leaves it off.
        const allowMethodSpoofing = this.configRepository.has("http.allowMethodSpoofing")
            ? this.configRepository.getOrFail<boolean>("http.allowMethodSpoofing") === true
            : FormMethodOverride.ALLOWED_BY_DEFAULT;

        // The request id policy, registered by HttpFrameworkModule from the
        // (optional) `http.requestId` block: whether the server gives each
        // request an id, and where the id is shown. A minimal kernel with no
        // HttpFrameworkModule falls back to the standard policy, as the
        // security-header stamper above does.
        const requestIdPolicyConstructor = RequestIdPolicy as unknown as ServiceConstructor<RequestIdPolicy>;
        const requestIdPolicy = this.serviceContainer.has(requestIdPolicyConstructor)
            ? await this.serviceContainer.resolve(requestIdPolicyConstructor)
            : RequestIdPolicy.standard();

        // The application's public folder, which the server walks as it
        // starts. In development the walk is repeated for a request that
        // finds neither a file nor a route, so a file added while the server
        // runs is served without a restart.
        const publicFileIndex = new PublicFileIndex({
            publicFolderPath: `${this.basePath}/${PublicFileIndex.FOLDER_NAME}`,
            refreshesOnMiss: this.configRepository.get<string>("app.environment", "development") === "development",
        });

        this.serverManager = new ServerManager({
            router: this.router,
            middlewareGlobalRegistry: this.middlewareGlobalRegistry,
            inputTransformGlobalRegistry: this.inputTransformGlobalRegistry,
            corsRequestProcessor: this.corsRequestProcessor,
            serviceContainer: this.serviceContainer,
            trustedProxyResolver: trustedProxyResolver,
            cookieManager: cookieManager,
            securityHeaderStamper: securityHeaderStamper,
            urlGenerator: urlGenerator,
            hostname: this.hostname,
            port: this.port,
            exceptionHandlers: this.exceptionHandlers,
            errorViews: this.errorViews,
            globalMaxBodySize: globalMaxBodySize,
            inputExpander: inputExpander,
            jsonBodyShapeGuard: jsonBodyShapeGuard,
            streamingConfig: streamingConfig,
            sessionBinding: sessionBinding,
            authBinding: authBinding,
            viewRenderer: viewRenderer,
            allowMethodSpoofing: allowMethodSpoofing,
            requestIdPolicy: requestIdPolicy,
            publicFileIndex: publicFileIndex,
            ...(this.instanceRecorder !== null ? { instanceRecorder: this.instanceRecorder } : {}),
        });
        this.serverManager.boot();
    }

    public run(): void
    {
        this.serverManager.startAll();
    }

    public async stop(options?: HttpServerStopOptions): Promise<void>
    {
        await this.serverManager.stopAll(options);
    }

    /**
     * Best-effort release of the server instance files — the failure-path
     * sibling of the removal `stop()` performs, for a `run()` that threw
     * after the bind had already succeeded. Safe pre-boot: a kernel that
     * never built its ServerManager has nothing to release.
     */
    public releaseServerInstanceFiles(): void
    {
        if (this.serverManager === undefined)
        {
            return;
        }

        this.serverManager.releaseInstanceFiles();
    }

    /**
     * Run every userland module's `shutdown()` hook in reverse registration
     * order — the shutdown coordinator's userland teardown pass. Returns
     * the collected hook failures (the pass continues past them).
     */
    public async shutdownUserlandModules(
        onModuleHook: (moduleName: string) => void
    ): Promise<readonly ModuleShutdownFailure[]>
    {
        if (this.moduleRegistrar === null)
        {
            return [];
        }

        return this.moduleRegistrar.shutdownAll(this.serviceContainer, onModuleHook);
    }

    /**
     * Run every framework module's `shutdown()` hook in reverse
     * registration order — the most recently registered module tears
     * down first, so Logging (registered first) always closes last —
     * after the userland pass, so app modules could still use framework
     * services during their own teardown. Continue-on-error like the
     * userland pass. Each hook receives the run's live shutdown budget
     * so a waiting hook can size its wait to what actually remains.
     */
    public async shutdownFrameworkModules(
        onModuleHook: (moduleName: string) => void,
        shutdownBudget?: ShutdownBudget
    ): Promise<readonly ModuleShutdownFailure[]>
    {
        const failures: ModuleShutdownFailure[] = [];

        for (const frameworkModule of [...this.frameworkModules].reverse())
        {
            const moduleName = readConstructorName(frameworkModule.constructor);
            onModuleHook(moduleName);

            try
            {
                await frameworkModule.shutdown(this.serviceContainer, shutdownBudget);
            }
            catch (error)
            {
                failures.push({ moduleName: moduleName, error: error });
            }
        }

        return failures;
    }

    public get serverPort(): number
    {
        return this.serverManager.boundPort;
    }

    public get serverUrl(): string
    {
        return this.serverManager.url;
    }

    public get container(): ServiceContainer
    {
        // The service container is assigned during boot(). Accessing it before boot completes
        // returns undefined at runtime despite the TypeScript type claiming ServiceContainer.
        // Guard against misuse with a clear error so the problem surfaces immediately.
        if (this.serviceContainer === undefined)
        {
            throw new Error("Cannot access the service container before the system kernel has booted.");
        }

        return this.serviceContainer;
    }

    private async resolveDependencyMapArtefacts(
        installedCompiledArtefacts: CompiledArtefacts | null
    ): Promise<CompiledDependencyMapArtefacts>
    {
        if (installedCompiledArtefacts !== null)
        {
            return new CompiledDependencyMapHydrator().hydrate(installedCompiledArtefacts);
        }

        const dependencyMapCompiler = new DependencyMapCompiler();
        return dependencyMapCompiler.compile({ basePath: this.basePath });
    }

    private createServiceContainer(
        compiledDependencyMapArtefacts: CompiledDependencyMapArtefacts,
        installedCompiledArtefacts: CompiledArtefacts | null
    ): ServiceContainer
    {
        const compiledClassRegistry = installedCompiledArtefacts?.classRegistry;

        return new ServiceContainer({
            basePath: this.basePath,
            dependencyMap: compiledDependencyMapArtefacts.dependencyMap,
            classNameIndex: compiledDependencyMapArtefacts.classNameIndex,
            ...(compiledClassRegistry === undefined ? {} : { compiledClassRegistry: compiledClassRegistry }),
        });
    }

    private registerFrameworkSingletons(serviceContainer: ServiceContainer): void
    {
        // Each framework singleton is registered with an explicit `typeName` string
        // literal. This is critical for production bundles: identifier-mangling
        // minifiers rewrite `Application.name`, `Router.name`, etc. to short opaque
        // identifiers, but string literals are preserved verbatim. Userland modules
        // resolve these instances via parameter-type-name injection (e.g. a
        // controller declaring `private router: Router` triggers a lookup of
        // `findByTypeName("Router")`) — that string comes from the AST scan
        // performed before minification, so the registry must be keyed by the
        // same pre-minification string for the lookup to succeed.
        //
        // `Application`'s constructor takes a specific `ApplicationOptions` argument, so it does
        // not satisfy `ServiceConstructor`'s permissive `(...args: unknown[])` signature under
        // strict variance. The cast is safe: the container only ever needs the class as a token
        // identity and never instantiates framework-registered singletons itself.
        serviceContainer.registerFrameworkSingleton(
            Application as unknown as ServiceConstructor<Application>,
            this.application,
            "Application"
        );
        serviceContainer.registerFrameworkSingleton(ConfigRepository, this.configRepository, "ConfigRepository");
        serviceContainer.registerFrameworkSingleton(Router, this.router, "Router");
        serviceContainer.registerFrameworkSingleton(
            MiddlewareGlobalRegistry,
            this.middlewareGlobalRegistry,
            "MiddlewareGlobalRegistry"
        );
        serviceContainer.registerFrameworkSingleton(
            MiddlewareGroupRegistry,
            this.middlewareGroupRegistry,
            "MiddlewareGroupRegistry"
        );
        serviceContainer.registerFrameworkSingleton(
            MiddlewareAliasRegistry,
            this.middlewareAliasRegistry,
            "MiddlewareAliasRegistry"
        );

        if (this.corsRequestProcessor !== null)
        {
            serviceContainer.registerFrameworkSingleton(
                CorsRequestProcessor,
                this.corsRequestProcessor,
                "CorsRequestProcessor"
            );
        }
    }

    private registerFrameworkModules(serviceContainer: ServiceContainer): void
    {
        for (const frameworkModule of this.frameworkModules)
        {
            frameworkModule.register(serviceContainer);
        }
    }

    /**
     * Second-pass hook for framework modules — runs after userland config has
     * been merged into the global tree, so each module's {@link FrameworkModule.boot}
     * implementation may read `config(...)` to validate the keys it depends on.
     * Failures here surface as a fatal boot error rather than a deferred
     * `ConfigKeyMissingError` at first use.
     */
    private async bootFrameworkModules(serviceContainer: ServiceContainer): Promise<void>
    {
        for (const frameworkModule of this.frameworkModules)
        {
            await frameworkModule.boot(serviceContainer);
        }
    }

    /**
     * Runs every userland module's `events()` hook inside the event
     * dispatcher's one registration window, then closes it, so the
     * listeners are fixed before any module boots. Returns the listener
     * and subscriber classes registered: graph validation walks their
     * dependencies, as it walks a class binding's. A kernel booted
     * without the Events module gives each hook a registrar that refuses
     * every registration.
     */
    private async registerEventListeners(moduleRegistrar: ModuleRegistrar): Promise<readonly ServiceConstructor[]>
    {
        if (this.serviceContainer.has(EventDispatcher) === false)
        {
            moduleRegistrar.registerEventListeners(ListenerRegistrationWindow.withoutDispatcher());

            return [];
        }

        const dispatcher = await this.serviceContainer.resolve(EventDispatcher);
        const registrationWindow = dispatcher.openRegistration();

        moduleRegistrar.registerEventListeners(registrationWindow);
        registrationWindow.close();

        return registrationWindow.listenerClasses();
    }

    /**
     * Runs every userland module's `schedule()` hook inside the queue's one
     * schedule registration, then closes it, so the schedule is fixed
     * before any module boots. Returns the job classes the modules
     * scheduled: graph validation walks their dependencies, as it walks a
     * listener's. A kernel booted without the Queue module gives each hook
     * a schedule that refuses every entry.
     */
    private async registerSchedules(moduleRegistrar: ModuleRegistrar): Promise<readonly ServiceConstructor[]>
    {
        const queueManagerConstructor = QueueManager as unknown as ServiceConstructor<QueueManager>;

        if (this.serviceContainer.has(queueManagerConstructor) === false)
        {
            moduleRegistrar.registerSchedules(ScheduleRegistrationWindow.withoutQueue());

            return [];
        }

        const queues = await this.serviceContainer.resolve(queueManagerConstructor);
        const registrationWindow = queues.openScheduleRegistration();

        moduleRegistrar.registerSchedules(registrationWindow);
        registrationWindow.close();

        return registrationWindow.validatedJobClasses();
    }

    private async loadUserlandModules(installedCompiledArtefacts: CompiledArtefacts | null): Promise<ModuleRegistrar>
    {
        const moduleDiscoverer = new ModuleDiscoverer();
        const moduleLoader = new ModuleLoader();
        const compiledClassRegistry = installedCompiledArtefacts?.classRegistry ?? null;

        const discoveredModuleFiles = await moduleDiscoverer.discover(this.basePath, compiledClassRegistry);
        const loadedModules = await moduleLoader.loadAll(discoveredModuleFiles, compiledClassRegistry);

        return new ModuleRegistrar(loadedModules);
    }
}

