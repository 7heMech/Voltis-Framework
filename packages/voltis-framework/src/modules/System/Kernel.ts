import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import { DependencyMapCompiler } from "@voltis/modules/Container/MapCompilation/DependencyMapCompiler";
import type { CompiledDependencyMapArtefacts } from "@voltis/modules/Container/MapCompilation/DependencyMapCompiler";
import { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import { Router } from "@voltis/modules/Http/main";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { MiddlewareGroupRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGroupRegistry";
import { MiddlewareAliasRegistry } from "@voltis/modules/Http/Middleware/MiddlewareAliasRegistry";
import { ServerManager } from "@voltis/modules/Server/ServerManager";
import { Application } from "@voltis/modules/System/Application";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { ModuleDiscoverer } from "@voltis/modules/System/ModuleRegistry/ModuleDiscoverer";
import { ModuleLoader } from "@voltis/modules/System/ModuleRegistry/ModuleLoader";
import { ModuleRegistrar } from "@voltis/modules/System/ModuleRegistry/ModuleRegistrar";

export type KernelOptions = {
    readonly basePath: string;
    readonly application: Application;
    readonly configRepository: ConfigRepository;
    readonly router: Router;
    readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    readonly corsRequestProcessor: CorsRequestProcessor | null;
    readonly hostname: string;
    readonly port: number;
};

export class Kernel
{
    private readonly basePath: string;
    private readonly application: Application;
    private readonly configRepository: ConfigRepository;
    private readonly router: Router;
    private readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    private readonly middlewareGroupRegistry: MiddlewareGroupRegistry;
    private readonly middlewareAliasRegistry: MiddlewareAliasRegistry;
    private readonly corsRequestProcessor: CorsRequestProcessor | null;
    private readonly hostname: string;
    private readonly port: number;
    private serverManager!: ServerManager;
    private serviceContainer!: ServiceContainer;

    public constructor(options: KernelOptions)
    {
        this.basePath = options.basePath;
        this.application = options.application;
        this.configRepository = options.configRepository;
        this.router = options.router;
        this.middlewareGlobalRegistry = options.middlewareGlobalRegistry;
        this.middlewareGroupRegistry = new MiddlewareGroupRegistry();
        this.middlewareAliasRegistry = new MiddlewareAliasRegistry();
        this.corsRequestProcessor = options.corsRequestProcessor;
        this.hostname = options.hostname;
        this.port = options.port;
    }

    public async boot(): Promise<void>
    {
        // TODO: Remove these console.logs and use a structured logger, logging module to be created.
        console.log("Kernel booting...");

        console.log("Compiling dependency map...");
        const compiledDependencyMapArtefacts = await this.compileDependencyMap();
        console.log(`Dependency map compiled with ${compiledDependencyMapArtefacts.dependencyMap.size} classes.`);

        this.serviceContainer = this.createServiceContainer(compiledDependencyMapArtefacts);
        this.registerFrameworkSingletons(this.serviceContainer);

        console.log("Discovering userland modules...");
        const moduleRegistrar = await this.loadUserlandModules();
        console.log(`Discovered ${moduleRegistrar.moduleCount()} userland modules.`);

        console.log("Collecting module config contributions...");
        moduleRegistrar.collectConfigContributions(this.configRepository);

        console.log("Registering module bindings...");
        moduleRegistrar.registerAll(this.serviceContainer);

        console.log("Validating dependency graph...");
        this.serviceContainer.validateGraph();
        console.log("Dependency graph validation succeeded.");

        console.log("Registering module middleware groups and aliases...");
        moduleRegistrar.registerMiddlewareGroups(
            this.middlewareGroupRegistry,
            this.middlewareAliasRegistry
        );

        console.log("Booting modules...");
        await moduleRegistrar.bootAll(this.serviceContainer);

        console.log("Compiling routes...");
        this.router.compile(this.middlewareGroupRegistry, this.middlewareAliasRegistry, this.serviceContainer);
        console.log(`Routing initialised with ${this.router.count()} compiled routes.`);

        this.serverManager = new ServerManager({
            router: this.router,
            middlewareGlobalRegistry: this.middlewareGlobalRegistry,
            corsRequestProcessor: this.corsRequestProcessor,
            serviceContainer: this.serviceContainer,
            hostname: this.hostname,
            port: this.port,
        });
        this.serverManager.boot();
    }

    public run(): void
    {
        this.serverManager.startAll();
    }

    public get container(): ServiceContainer
    {
        // The service container is assigned during boot(). Accessing it before boot completes
        // returns undefined at runtime despite the TypeScript type claiming ServiceContainer.
        // Guard against misuse with a clear error so the problem surfaces immediately.
        if (this.serviceContainer === undefined)
        {
            throw new Error("Cannot access the service container before the kernel has booted.");
        }

        return this.serviceContainer;
    }

    private async compileDependencyMap(): Promise<CompiledDependencyMapArtefacts>
    {
        const dependencyMapCompiler = new DependencyMapCompiler();
        return dependencyMapCompiler.compile({ basePath: this.basePath });
    }

    private createServiceContainer(compiledDependencyMapArtefacts: CompiledDependencyMapArtefacts): ServiceContainer
    {
        return new ServiceContainer({
            basePath: this.basePath,
            dependencyMap: compiledDependencyMapArtefacts.dependencyMap,
            classNameIndex: compiledDependencyMapArtefacts.classNameIndex,
        });
    }

    private registerFrameworkSingletons(serviceContainer: ServiceContainer): void
    {
        // `Application`'s constructor takes a specific `ApplicationOptions` argument, so it does
        // not satisfy `ServiceConstructor`'s permissive `(...args: unknown[])` signature under
        // strict variance. The cast is safe: the container only ever needs the class as a token
        // identity and never instantiates framework-registered singletons itself.
        serviceContainer.registerFrameworkSingleton(
            Application as unknown as ServiceConstructor<Application>,
            this.application
        );
        serviceContainer.registerFrameworkSingleton(ConfigRepository, this.configRepository);
        serviceContainer.registerFrameworkSingleton(Router, this.router);
        serviceContainer.registerFrameworkSingleton(MiddlewareGlobalRegistry, this.middlewareGlobalRegistry);
        serviceContainer.registerFrameworkSingleton(MiddlewareGroupRegistry, this.middlewareGroupRegistry);
        serviceContainer.registerFrameworkSingleton(MiddlewareAliasRegistry, this.middlewareAliasRegistry);

        if (this.corsRequestProcessor !== null)
        {
            serviceContainer.registerFrameworkSingleton(CorsRequestProcessor, this.corsRequestProcessor);
        }
    }

    private async loadUserlandModules(): Promise<ModuleRegistrar>
    {
        const moduleDiscoverer = new ModuleDiscoverer();
        const moduleLoader = new ModuleLoader();

        const discoveredModuleFiles = await moduleDiscoverer.discover(this.basePath);
        const loadedModules = await moduleLoader.loadAll(discoveredModuleFiles);

        return new ModuleRegistrar(loadedModules);
    }
}

