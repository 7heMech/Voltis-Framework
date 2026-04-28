import { ClassMetadataSerialiser } from "@voltis/modules/Container/Cache/ClassMetadataSerialiser";
import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import { DependencyMapBuilder } from "@voltis/modules/Container/MapCompilation/DependencyMapBuilder";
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
import type { CompiledArtefacts } from "@voltis/modules/System/CompiledArtefacts";
import { getCompiledArtefacts } from "@voltis/modules/System/CompiledArtefacts";
import type { DependencyMap } from "@voltis/modules/Container/Types/DependencyMap";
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

        const installedCompiledArtefacts = getCompiledArtefacts();

        if (installedCompiledArtefacts !== null)
        {
            console.log("Loading pre-compiled dependency map from bundled artefacts...");
        }
        else
        {
            console.log("Compiling dependency map...");
        }

        const compiledDependencyMapArtefacts = await this.resolveDependencyMapArtefacts(installedCompiledArtefacts);
        console.log(`Dependency map ready with ${compiledDependencyMapArtefacts.dependencyMap.size} classes.`);

        this.serviceContainer = this.createServiceContainer(compiledDependencyMapArtefacts, installedCompiledArtefacts);
        this.registerFrameworkSingletons(this.serviceContainer);

        console.log("Discovering userland modules...");
        const moduleRegistrar = await this.loadUserlandModules(installedCompiledArtefacts);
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

    private async resolveDependencyMapArtefacts(
        installedCompiledArtefacts: CompiledArtefacts | null
    ): Promise<CompiledDependencyMapArtefacts>
    {
        if (installedCompiledArtefacts !== null)
        {
            return this.deserialiseDependencyMapFromCompiledArtefacts(installedCompiledArtefacts);
        }

        const dependencyMapCompiler = new DependencyMapCompiler();
        return dependencyMapCompiler.compile({ basePath: this.basePath });
    }

    /**
     * Re-hydrate the dependency map from the embedded JSON payload that the
     * `voltis build` wrapper installed via `setCompiledArtefacts`.
     *
     * In bundled production we cannot run the AST scan — the source files do
     * not exist on disk — so we use the same `ClassMetadataSerialiser` and
     * `DependencyMapBuilder` the cache loader uses, just sourced from an
     * inlined JSON object instead of a file read. The resulting dependency
     * map is shape-identical to the one the dev compiler would produce.
     */
    private deserialiseDependencyMapFromCompiledArtefacts(
        installedCompiledArtefacts: CompiledArtefacts
    ): CompiledDependencyMapArtefacts
    {
        const classMetadataSerialiser = new ClassMetadataSerialiser();
        const dependencyMapBuilder = new DependencyMapBuilder();

        for (const cacheFileEntry of installedCompiledArtefacts.dependencyMapPayload.entries)
        {
            for (const serialisedClassMetadata of cacheFileEntry.classMetadata)
            {
                dependencyMapBuilder.addClassMetadata(
                    classMetadataSerialiser.deserialise(serialisedClassMetadata)
                );
            }
        }

        const dependencyMap = dependencyMapBuilder.build();

        return {
            dependencyMap: dependencyMap,
            classNameIndex: this.buildClassNameIndex(dependencyMap),
        };
    }

    private buildClassNameIndex(dependencyMap: DependencyMap): ReadonlyMap<string, readonly string[]>
    {
        const classNameIndex = new Map<string, string[]>();

        for (const [classKey, classMetadata] of dependencyMap)
        {
            let entriesForName = classNameIndex.get(classMetadata.className);

            if (entriesForName === undefined)
            {
                entriesForName = [];
                classNameIndex.set(classMetadata.className, entriesForName);
            }

            entriesForName.push(classKey);
        }

        return classNameIndex;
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

